/**
 * TLC DOT graph decoding.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { type PortableObject, type PortableValue, stringify, unsafeCanonicalize } from "./Canonical.js"
import { type CanonicalGraph, GraphValidationError, unsafeMakeGraph } from "./Graph.js"

/**
 * Options controlling TLC state and action projection.
 *
 * @category models
 * @since 0.31.0
 */
export interface ParseTlcDotOptions {
  readonly variables?: ReadonlyArray<string>
  readonly actionLabels?: Readonly<Record<string, unknown>>
  readonly state?: (assignments: PortableObject) => unknown
  /** Separates a decoded TLC label into the graph action and optional observation. */
  readonly edge?: (label: unknown) => { readonly action: unknown; readonly observation?: unknown }
}

/**
 * Raised when TLC DOT output cannot be decoded without ambiguity.
 *
 * @category errors
 * @since 0.31.0
 */
export class TlcDotError extends Data.TaggedError("EffectMachineTlaDotError")<{
  readonly line: number | undefined
  readonly message: string
}> {}

interface Token {
  readonly kind: string
  readonly text: string
}

const fail = (message: string, line?: number): never => {
  throw new TlcDotError({ line, message })
}

const unescapeDotLabel = (value: string): string =>
  value.replace(/\\n/g, "\n").replace(/\\"/g, "\"").replace(/\\\\/g, "\\")

const decodeActionLabel = (raw: string, labels: Readonly<Record<string, unknown>> | undefined): unknown => {
  if (labels === undefined) return raw
  if (raw in labels) return labels[raw]
  const action = raw.match(/^<?([A-Za-z_][A-Za-z0-9_]*)\b/)?.[1]
  return action !== undefined && action in labels ? labels[action] : raw
}

const tokenize = (source: string): ReadonlyArray<Token> => {
  const tokens: Array<Token> = []
  let index = 0
  const push = (kind: string, text: string): void => {
    tokens.push({ kind, text })
    index += text.length
  }

  while (index < source.length) {
    const rest = source.slice(index)
    const whitespace = rest.match(/^\s+/)
    if (whitespace !== null) {
      index += whitespace[0].length
      continue
    }
    const compound = ["|->", "<<", ">>", "@@", ":>"].find((candidate) => rest.startsWith(candidate))
    if (compound !== undefined) {
      push(compound, compound)
      continue
    }
    const punctuation = rest[0]
    if (punctuation !== undefined && "{}[](),".includes(punctuation)) {
      push(punctuation, punctuation)
      continue
    }
    const stringLiteral = rest.match(/^"(?:\\.|[^"\\])*"/)
    if (stringLiteral !== null) {
      push("string", stringLiteral[0])
      continue
    }
    const numberLiteral = rest.match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?/)
    if (numberLiteral !== null) {
      push("number", numberLiteral[0])
      continue
    }
    const identifier = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/)
    if (identifier !== null) {
      push("identifier", identifier[0])
      continue
    }
    fail(`Could not tokenize TLA+ value near ${JSON.stringify(rest.slice(0, 40))}`)
  }
  return tokens
}

class Cursor {
  private position = 0

  constructor(private readonly tokens: ReadonlyArray<Token>) {}

  peek(): Token | undefined {
    return this.tokens[this.position]
  }

  consume(expected?: string): Token {
    const token = this.tokens[this.position]
    if (token === undefined) {
      throw new TlcDotError({
        line: undefined,
        message: `Unexpected end of TLA+ value; expected ${expected ?? "a token"}`
      })
    }
    if (expected !== undefined && token.kind !== expected && token.text !== expected) {
      fail(`Expected ${expected}, received ${token.text}`)
    }
    this.position += 1
    return token
  }
}

const parseValue = (cursor: Cursor): PortableValue => {
  const token = cursor.peek()
  if (token === undefined) throw new TlcDotError({ line: undefined, message: "Unexpected end of TLA+ value" })

  if (token.kind === "string") return JSON.parse(cursor.consume("string").text) as string
  if (token.kind === "number") {
    const value = Number(cursor.consume("number").text)
    if (!Number.isFinite(value)) fail("TLC emitted a non-finite number")
    return value
  }
  if (token.kind === "identifier") {
    const value = cursor.consume("identifier").text
    if (value === "TRUE") return true
    if (value === "FALSE") return false
    if (value === "Null" || value === "NULL") return null
    return value
  }
  if (token.text === "{") {
    cursor.consume("{")
    const values: Array<PortableValue> = []
    while (cursor.peek()?.text !== "}") {
      values.push(parseValue(cursor))
      if (cursor.peek()?.text === ",") cursor.consume(",")
    }
    cursor.consume("}")
    return values.sort((left, right) => stringify(left).localeCompare(stringify(right)))
  }
  if (token.text === "<<") {
    cursor.consume("<<")
    const values: Array<PortableValue> = []
    while (cursor.peek()?.text !== ">>") {
      values.push(parseValue(cursor))
      if (cursor.peek()?.text === ",") cursor.consume(",")
    }
    cursor.consume(">>")
    return values
  }
  if (token.text === "[") {
    cursor.consume("[")
    const entries: Array<readonly [string, PortableValue]> = []
    while (cursor.peek()?.text !== "]") {
      const key = String(parseValue(cursor))
      cursor.consume("|->")
      entries.push([key, parseValue(cursor)])
      if (cursor.peek()?.text === ",") cursor.consume(",")
    }
    cursor.consume("]")
    return unsafeCanonicalize(Object.fromEntries(entries))
  }
  if (token.text === "(") {
    cursor.consume("(")
    const entries: Array<readonly [string, PortableValue]> = []
    while (cursor.peek()?.text !== ")") {
      const key = String(parseValue(cursor))
      cursor.consume(":>")
      entries.push([key, parseValue(cursor)])
      if (cursor.peek()?.text === "@@") cursor.consume("@@")
    }
    cursor.consume(")")
    return unsafeCanonicalize(Object.fromEntries(entries))
  }
  return fail(`Unsupported TLA+ token ${token.text}`)
}

const parseAssignment = (source: string): readonly [string, PortableValue] => {
  const normalized = source.replace(/^\/\\\s*/, "").trim()
  const separator = normalized.indexOf("=")
  if (separator < 1) fail(`Could not parse TLC assignment ${JSON.stringify(source)}`)
  const name = normalized.slice(0, separator).trim()
  const cursor = new Cursor(tokenize(normalized.slice(separator + 1).trim()))
  const value = parseValue(cursor)
  if (cursor.peek() !== undefined) fail(`Unexpected trailing tokens in TLC assignment ${JSON.stringify(source)}`)
  return [name, value]
}

const parseStateLabel = (raw: string, variables: ReadonlyArray<string> | undefined): PortableObject => {
  const lines = unescapeDotLabel(raw).split("\n").map((line) => line.trim()).filter(Boolean)
  const assignments: Array<string> = []
  let current = ""
  for (const line of lines) {
    if (line.startsWith("/\\") || line.includes("=")) {
      if (current.length > 0) assignments.push(current)
      current = line
    } else if (current.length === 0) {
      fail(`TLC state label contains a continuation without an assignment: ${line}`)
    } else {
      current = `${current} ${line}`
    }
  }
  if (current.length > 0) assignments.push(current)

  const entries = assignments.map(parseAssignment)
  const names = entries.map(([name]) => name)
  if (new Set(names).size !== names.length) fail("TLC state label contains duplicate variable assignments")
  if (variables !== undefined) {
    const expected = new Set(variables)
    const actual = new Set(names)
    const missing = variables.filter((name) => !actual.has(name))
    const unexpected = names.filter((name) => !expected.has(name))
    if (missing.length > 0 || unexpected.length > 0) {
      fail(`TLC state variables differ: missing [${missing.join(", ")}], unexpected [${unexpected.join(", ")}]`)
    }
  }
  return unsafeCanonicalize(Object.fromEntries(entries)) as PortableObject
}

const unsafeParseTlcDot = (source: string, options: ParseTlcDotOptions): CanonicalGraph => {
  const nodePattern = /^\s*([\-\d]+) \[label="((?:\\.|[^"\\])*)"([^\]]*)\]/
  const edgePattern = /^\s*([\-\d]+) -> ([\-\d]+) \[label="((?:\\.|[^"\\])*)"/
  const nodes = new Map<string, unknown>()
  const initialIds = new Set<string>()
  const pendingEdges: Array<{ readonly from: string; readonly to: string; readonly action: unknown }> = []

  for (const [offset, line] of source.split(/\r?\n/).entries()) {
    const node = line.match(nodePattern)
    if (node !== null) {
      const id = node[1]!
      if (nodes.has(id)) fail(`Duplicate TLC DOT node ${id}`, offset + 1)
      const assignments = parseStateLabel(node[2]!, options.variables)
      nodes.set(id, options.state?.(assignments) ?? assignments)
      if (/style\s*=\s*"?filled"?/.test(node[3]!)) initialIds.add(id)
      continue
    }
    const edge = line.match(edgePattern)
    if (edge !== null) {
      const rawAction = unescapeDotLabel(edge[3]!).trim()
      pendingEdges.push({
        from: edge[1]!,
        to: edge[2]!,
        action: decodeActionLabel(rawAction, options.actionLabels)
      })
    }
  }

  const value = (id: string): unknown => {
    const state = nodes.get(id)
    if (state === undefined) fail(`TLC DOT edge references unknown node ${id}`)
    return state
  }
  return unsafeMakeGraph({
    initial: [...initialIds].map(value),
    states: [...nodes.values()],
    edges: pendingEdges.map(({ action, from, to }) => {
      const projected = options.edge?.(action)
      return {
        source: value(from),
        target: value(to),
        action: projected === undefined ? action : projected.action,
        ...(projected !== undefined && "observation" in projected
          ? { observation: projected.observation }
          : {})
      }
    })
  })
}

/**
 * Parses TLC's action-labeled DOT output into a canonical finite graph.
 *
 * @category encoding
 * @since 0.31.0
 */
export const parseTlcDot = (
  source: string,
  options: ParseTlcDotOptions = {}
): Effect.Effect<CanonicalGraph, TlcDotError | GraphValidationError> =>
  Effect.try({
    try: () => unsafeParseTlcDot(source, options),
    catch: (cause) =>
      cause instanceof TlcDotError || cause instanceof GraphValidationError
        ? cause
        : new TlcDotError({ line: undefined, message: String(cause) })
  })
