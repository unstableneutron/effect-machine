/**
 * TLC artifacts for an already discovered rich finite-statechart relation.
 *
 * @since 0.31.0
 */

import { hash, type PortableObject, type PortableValue, unsafeCanonicalize } from "./Canonical.js"
import type { CanonicalGraph } from "./Graph.js"
import { evaluateRichPredicate, type RichInvariant, type RichLogicalState } from "./RichModel.js"

/** Generated explicit finite TLA+ relation and its decoding contract. */
export interface RichTlaArtifacts {
  readonly moduleName: string
  readonly module: string
  readonly proofConfig: string
  readonly equivalenceConfig: string
  readonly variables: readonly ["node"]
  readonly actionLabels: Readonly<Record<string, PortableValue>>
  readonly decodeState: (assignments: PortableObject) => RichLogicalState
  readonly decodeEdge: (label: unknown) => { readonly action: unknown; readonly observation: unknown }
}

const tlaSet = (values: ReadonlyArray<number>): string => `{${values.join(", ")}}`

/**
 * Encodes a complete reference graph as an explicit transition relation.
 *
 * TLC checks reachability and serializable invariants over this relation. It
 * does not independently reimplement statechart selection semantics.
 */
export const generateRichTla = (
  graph: CanonicalGraph,
  invariants: ReadonlyArray<RichInvariant>
): RichTlaArtifacts => {
  if (graph.states.length === 0 || graph.initial.length === 0) {
    throw new Error("Rich TLC generation requires a non-empty finite graph")
  }
  const stateIndex = new Map(graph.states.map(({ id }, index) => [id, index]))
  const initial = graph.initial.map((id) => {
    const index = stateIndex.get(id)
    if (index === undefined) throw new Error(`Rich graph references missing initial state ${id}`)
    return index
  })
  const state = (id: string): number => {
    const index = stateIndex.get(id)
    if (index === undefined) throw new Error(`Rich graph edge references missing state ${id}`)
    return index
  }
  const invariantSets = invariants.map((invariant) =>
    graph.states.flatMap(({ value }, index) =>
      evaluateRichPredicate(invariant.predicate, value as unknown as RichLogicalState) ? [index] : []
    )
  )
  const actions = graph.edges.map((edge, index) =>
    [
      `Step_${index} ==`,
      `  /\\ node = ${state(edge.source)}`,
      `  /\\ node' = ${state(edge.target)}`
    ].join("\n")
  )
  const moduleName = `EffectMachineRich_${hash(unsafeCanonicalize({ graph: graph.hash, invariants })).slice(0, 16)}`
  const module = [
    `---- MODULE ${moduleName} ----`,
    "EXTENDS Integers, TLC",
    "",
    "\\* Explicit finite relation discovered by the independent reference interpreter.",
    "VARIABLE node",
    "",
    "vars == <<node>>",
    "",
    "NodeType ==",
    `  node \\in 0..${graph.states.length - 1}`,
    "",
    ...invariantSets.flatMap((allowed, index) => [
      `Invariant_${index} ==`,
      `  node \\in ${tlaSet(allowed)}`,
      ""
    ]),
    ...actions.flatMap((action) => [action, ""]),
    "Init ==",
    `  node \\in ${tlaSet(initial)}`,
    "",
    "Next ==",
    ...(actions.length === 0 ? ["  FALSE"] : actions.map((_, index) => `  \\/ Step_${index}`)),
    "",
    "Spec == Init /\\ [][Next]_vars",
    "",
    "===="
  ].join("\n")
  const proofConfig = [
    "SPECIFICATION Spec",
    "CHECK_DEADLOCK FALSE",
    "INVARIANT NodeType",
    ...invariants.map((_, index) => `INVARIANT Invariant_${index}`)
  ].join("\n")
  const equivalenceConfig = ["SPECIFICATION Spec", "CHECK_DEADLOCK FALSE"].join("\n")
  const actionLabels = Object.fromEntries(graph.edges.map((edge, index) => [
    `Step_${index}`,
    unsafeCanonicalize({ action: edge.action, observation: edge.observation ?? null })
  ]))
  const decodeState = (assignments: PortableObject): RichLogicalState => {
    const node = assignments.node
    if (!Number.isSafeInteger(node)) throw new Error(`TLC emitted invalid rich node ${String(node)}`)
    const value = graph.states[node as number]?.value
    if (value === undefined) throw new Error(`TLC emitted unknown rich node ${String(node)}`)
    return value as unknown as RichLogicalState
  }
  const decodeEdge = (label: unknown): { readonly action: unknown; readonly observation: unknown } => {
    if (typeof label !== "object" || label === null || Array.isArray(label)) {
      throw new Error("TLC emitted an invalid rich edge label")
    }
    const value = label as Readonly<Record<string, unknown>>
    if (!("action" in value) || !("observation" in value)) {
      throw new Error("TLC emitted an incomplete rich edge label")
    }
    return { action: value.action, observation: value.observation }
  }
  return {
    moduleName,
    module,
    proofConfig,
    equivalenceConfig,
    variables: ["node"],
    actionLabels,
    decodeState,
    decodeEdge
  }
}
