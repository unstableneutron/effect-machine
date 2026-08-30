/**
 * Independent TLA+ compiler for the strong finite subset.
 *
 * @since 0.31.0
 */

import { hash, type PortableValue, stringify, unsafeCanonicalize } from "./Canonical.js"
import {
  type FiniteScalar,
  type ResolvedStrongModel,
  type StrongExpression,
  type StrongInput,
  type StrongState
} from "./StrongModel.js"

/**
 * Generated TLA+ module, configurations, and decoding contract.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongTlaArtifacts {
  readonly moduleName: string
  readonly module: string
  readonly proofConfig: string
  readonly equivalenceConfig: string
  readonly variables: ReadonlyArray<string>
  readonly actionLabels: Readonly<Record<string, PortableValue>>
  readonly decodeState: (assignments: Readonly<Record<string, PortableValue>>) => StrongState
}

const tlaString = (value: string): string => JSON.stringify(value).replace(/\\u([0-9a-fA-F]{4})/g, "\\\\u$1")

const tlaValue = (value: FiniteScalar): string => {
  if (typeof value === "string") return tlaString(value)
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  return String(value)
}

const variableNames = (model: ResolvedStrongModel): ReadonlyMap<string, string> =>
  new Map(model.variables.map((variable, index) => [variable.name, `v${index}`]))

const eventValue = (input: StrongInput, path: ReadonlyArray<string>): FiniteScalar => {
  let current: PortableValue | undefined = input.payload
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment)
      current = Number.isSafeInteger(index) && index >= 0 ? current[index] : undefined
    } else if (typeof current === "object" && current !== null) {
      current = (current as Readonly<Record<string, PortableValue>>)[segment]
    } else {
      current = undefined
    }
  }
  if (typeof current !== "boolean" && typeof current !== "string" && typeof current !== "number") {
    throw new Error(`Event path ${path.join(".")} does not resolve to a finite scalar for ${input.label}`)
  }
  return current
}

const expressionToTla = (
  expression: StrongExpression,
  names: ReadonlyMap<string, string>,
  input: StrongInput | undefined
): string => {
  switch (expression._tag) {
    case "Literal":
      return tlaValue(expression.value)
    case "Variable":
      return names.get(expression.name)!
    case "Event":
      if (input === undefined) throw new Error("Invariant expression cannot reference an event")
      return tlaValue(eventValue(input, expression.path))
    case "Not":
      return `~(${expressionToTla(expression.value, names, input)})`
    case "If":
      return `(IF ${expressionToTla(expression.condition, names, input)} THEN ${
        expressionToTla(expression.whenTrue, names, input)
      } ELSE ${expressionToTla(expression.whenFalse, names, input)})`
    default: {
      const operators = {
        And: "/\\",
        Or: "\\/",
        Equal: "=",
        NotEqual: "/=",
        LessThan: "<",
        LessThanOrEqual: "<=",
        GreaterThan: ">",
        GreaterThanOrEqual: ">=",
        Add: "+",
        Subtract: "-"
      } as const
      return `(${expressionToTla(expression.left, names, input)} ${operators[expression._tag]} ${
        expressionToTla(expression.right, names, input)
      })`
    }
  }
}

const renderSet = (values: ReadonlyArray<FiniteScalar>): string => `{${values.map(tlaValue).join(", ")}}`

const renderAction = (
  model: ResolvedStrongModel,
  input: StrongInput,
  names: ReadonlyMap<string, string>,
  variables: ReadonlyArray<string>
): string => {
  const transitions = model.transitions.filter((transition) => transition.event === input.action)
  const branches = transitions.map((transition) => {
    const guard = transition.guard === undefined ? "TRUE" : expressionToTla(transition.guard, names, input)
    const assignments = [
      `/\\ control' = ${tlaString(transition.target ?? transition.source)}`,
      ...model.variables.map((variable) => {
        const name = names.get(variable.name)!
        const update = transition.updates?.[variable.name]
        return `/\\ ${name}' = ${update === undefined ? name : expressionToTla(update, names, input)}`
      })
    ]
    return {
      condition: `control = ${tlaString(transition.source)} /\\ (${guard})`,
      body: assignments.join("\n        ")
    }
  })
  return [
    `${input.label} ==`,
    "  CASE",
    ...branches.flatMap((branch, index) => [
      `    ${index === 0 ? "" : "[] "}${branch.condition} ->`,
      `        ${branch.body}`
    ]),
    `    ${branches.length === 0 ? "" : "[] "}OTHER -> UNCHANGED <<${variables.join(", ")}>>`
  ].join("\n")
}

const portableModel = (model: ResolvedStrongModel): PortableValue =>
  unsafeCanonicalize({
    name: model.name,
    controls: model.controls,
    variables: model.variables,
    events: model.events,
    initial: model.initial,
    transitions: model.transitions,
    invariants: model.invariants
  })

/**
 * Compiles a resolved model independently into TLA+ source and TLC configs.
 *
 * @category constructors
 * @since 0.31.0
 */
export const generateStrongTla = (model: ResolvedStrongModel): StrongTlaArtifacts => {
  const names = variableNames(model)
  const stateVariables = model.variables.map((variable) => names.get(variable.name)!)
  const variables = ["control", ...stateVariables]
  const moduleName = `EffectMachine_${hash(portableModel(model)).slice(0, 16)}`
  const invariants = model.invariants.map((invariant, index) => ({
    name: `Invariant_${index}`,
    body: expressionToTla(invariant.expression, names, undefined)
  }))
  const actions = model.inputs.map((input) => renderAction(model, input, names, variables))
  const next = model.inputs.map((input) => `  \\/ ${input.label}`).join("\n")
  const module = [
    `---- MODULE ${moduleName} ----`,
    "EXTENDS Integers, TLC",
    "",
    "\\* Generated from the finite strong-verification IR.",
    `VARIABLES ${variables.join(", ")}`,
    "",
    `vars == <<${variables.join(", ")}>>`,
    "",
    "TypeOK ==",
    `  /\\ control \\in ${renderSet(model.controls)}`,
    ...model.variables.map((variable) => `  /\\ ${names.get(variable.name)!} \\in ${renderSet(variable.values)}`),
    "",
    ...invariants.flatMap((invariant) => [`${invariant.name} ==`, `  ${invariant.body}`, ""]),
    ...actions.flatMap((action) => [action, ""]),
    "Init ==",
    `  /\\ control = ${tlaString(model.initial.control)}`,
    ...model.variables.map((variable) =>
      `  /\\ ${names.get(variable.name)!} = ${tlaValue(model.initial.values[variable.name]!)}`
    ),
    "",
    "Next ==",
    next,
    "",
    "Spec == Init /\\ [][Next]_vars",
    "",
    "===="
  ].join("\n")
  const proofConfig = [
    "SPECIFICATION Spec",
    "CHECK_DEADLOCK FALSE",
    "INVARIANT TypeOK",
    ...invariants.map((invariant) => `INVARIANT ${invariant.name}`)
  ].join("\n")
  const equivalenceConfig = ["SPECIFICATION Spec", "CHECK_DEADLOCK FALSE"].join("\n")
  const actionLabels = Object.fromEntries(model.inputs.map((input) => [
    input.label,
    unsafeCanonicalize({ action: input.action, payload: input.payload })
  ]))
  const decodeState = (assignments: Readonly<Record<string, PortableValue>>): StrongState => ({
    control: assignments.control as string,
    values: Object.fromEntries(model.variables.map((variable) => [
      variable.name,
      assignments[names.get(variable.name)!] as FiniteScalar
    ]))
  })
  return { moduleName, module, proofConfig, equivalenceConfig, variables, actionLabels, decodeState }
}

/**
 * Canonical portable material used to identify a strong model.
 *
 * @category encoding
 * @since 0.31.0
 */
export const strongModelMaterial = (model: ResolvedStrongModel): PortableValue => portableModel(model)

/**
 * Deterministic action key used by both generated backends.
 *
 * @category encoding
 * @since 0.31.0
 */
export const strongInputMaterial = (input: StrongInput): PortableValue =>
  unsafeCanonicalize({ action: input.action, payload: input.payload })

/**
 * Deterministic state key used by both generated backends.
 *
 * @category encoding
 * @since 0.31.0
 */
export const strongStateKey = (state: StrongState): string => stringify(unsafeCanonicalize(state))
