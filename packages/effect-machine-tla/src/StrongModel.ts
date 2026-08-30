/**
 * Serializable finite transition-system IR for strong verification.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { type PortableValue, PortableValueError, stringify, unsafeCanonicalize } from "./Canonical.js"

/**
 * Scalar values supported by the strong finite subset.
 *
 * @category models
 * @since 0.31.0
 */
export type FiniteScalar = boolean | number | string

/**
 * A declarative expression shared by the planner interpreter and TLA+
 * compiler.
 *
 * @category models
 * @since 0.31.0
 */
export type StrongExpression =
  | { readonly _tag: "Literal"; readonly value: FiniteScalar }
  | { readonly _tag: "Variable"; readonly name: string }
  | { readonly _tag: "Event"; readonly path: ReadonlyArray<string> }
  | { readonly _tag: "Not"; readonly value: StrongExpression }
  | {
    readonly _tag:
      | "And"
      | "Or"
      | "Equal"
      | "NotEqual"
      | "LessThan"
      | "LessThanOrEqual"
      | "GreaterThan"
      | "GreaterThanOrEqual"
      | "Add"
      | "Subtract"
    readonly left: StrongExpression
    readonly right: StrongExpression
  }
  | {
    readonly _tag: "If"
    readonly condition: StrongExpression
    readonly whenTrue: StrongExpression
    readonly whenFalse: StrongExpression
  }

/**
 * Constructors for the translatable expression subset.
 *
 * @category constructors
 * @since 0.31.0
 */
export const StrongExpr = {
  literal: (value: FiniteScalar): StrongExpression => ({ _tag: "Literal", value }),
  variable: (name: string): StrongExpression => ({ _tag: "Variable", name }),
  event: (...path: ReadonlyArray<string>): StrongExpression => ({ _tag: "Event", path }),
  not: (value: StrongExpression): StrongExpression => ({ _tag: "Not", value }),
  and: (left: StrongExpression, right: StrongExpression): StrongExpression => ({ _tag: "And", left, right }),
  or: (left: StrongExpression, right: StrongExpression): StrongExpression => ({ _tag: "Or", left, right }),
  equal: (left: StrongExpression, right: StrongExpression): StrongExpression => ({ _tag: "Equal", left, right }),
  notEqual: (left: StrongExpression, right: StrongExpression): StrongExpression => ({
    _tag: "NotEqual",
    left,
    right
  }),
  lessThan: (left: StrongExpression, right: StrongExpression): StrongExpression => ({
    _tag: "LessThan",
    left,
    right
  }),
  lessThanOrEqual: (left: StrongExpression, right: StrongExpression): StrongExpression => ({
    _tag: "LessThanOrEqual",
    left,
    right
  }),
  greaterThan: (left: StrongExpression, right: StrongExpression): StrongExpression => ({
    _tag: "GreaterThan",
    left,
    right
  }),
  greaterThanOrEqual: (left: StrongExpression, right: StrongExpression): StrongExpression => ({
    _tag: "GreaterThanOrEqual",
    left,
    right
  }),
  add: (left: StrongExpression, right: StrongExpression): StrongExpression => ({ _tag: "Add", left, right }),
  subtract: (left: StrongExpression, right: StrongExpression): StrongExpression => ({
    _tag: "Subtract",
    left,
    right
  }),
  if: (
    condition: StrongExpression,
    whenTrue: StrongExpression,
    whenFalse: StrongExpression
  ): StrongExpression => ({ _tag: "If", condition, whenTrue, whenFalse })
} as const

/**
 * One finite state variable and its complete domain.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongVariable {
  readonly name: string
  readonly values: ReadonlyArray<FiniteScalar>
}

/**
 * One public event and all concrete payload representatives.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongEvent {
  readonly name: string
  readonly payloads: ReadonlyArray<unknown>
}

/**
 * One guarded, simultaneous transition in the strong subset.
 *
 * At most one transition may exist for each source control and event name.
 * Missing or guard-disabled transitions are explicit labeled self-loops.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongTransition {
  readonly source: string
  readonly event: string
  readonly guard?: StrongExpression
  readonly target?: string
  readonly updates?: Readonly<Record<string, StrongExpression>>
}

/**
 * One named state invariant compiled independently to TLA+.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongInvariant {
  readonly name: string
  readonly expression: StrongExpression
}

/**
 * Serializable finite machine accepted by strong verification.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongModel {
  readonly name: string
  readonly controls: ReadonlyArray<string>
  readonly variables: ReadonlyArray<StrongVariable>
  readonly events: ReadonlyArray<StrongEvent>
  readonly initial: {
    readonly control: string
    readonly values: Readonly<Record<string, FiniteScalar>>
  }
  readonly transitions: ReadonlyArray<StrongTransition>
  readonly invariants?: ReadonlyArray<StrongInvariant>
}

/**
 * A concrete state in the strong finite subset.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongState {
  readonly control: string
  readonly values: Readonly<Record<string, FiniteScalar>>
}

/**
 * One fully enumerated public input.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongInput {
  readonly action: string
  readonly payload: PortableValue
  readonly label: string
}

/**
 * Conservative finite budgets checked before TLC or planner exploration.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongModelBudgets {
  readonly maxStates?: number
  readonly maxInputs?: number
  readonly maxTransitions?: number
}

/**
 * Resolved model with deterministic declaration order and cardinality
 * estimates.
 *
 * @category models
 * @since 0.31.0
 */
export interface ResolvedStrongModel {
  readonly name: string
  readonly controls: ReadonlyArray<string>
  readonly variables: ReadonlyArray<StrongVariable>
  readonly events: ReadonlyArray<{ readonly name: string; readonly payloads: ReadonlyArray<PortableValue> }>
  readonly inputs: ReadonlyArray<StrongInput>
  readonly initial: StrongState
  readonly transitions: ReadonlyArray<StrongTransition>
  readonly invariants: ReadonlyArray<StrongInvariant>
  readonly estimates: {
    readonly states: number
    readonly inputs: number
    readonly transitions: number
  }
  readonly budgets: {
    readonly maxStates: number
    readonly maxInputs: number
    readonly maxTransitions: number
  }
}

/**
 * Raised when a strong model is ambiguous, unbounded, or structurally
 * untranslatable.
 *
 * @category errors
 * @since 0.31.0
 */
export class StrongModelError extends Data.TaggedError("EffectMachineTlaStrongModelError")<{
  readonly path: string
  readonly reason:
    | "budget"
    | "duplicate"
    | "empty"
    | "expression"
    | "initial"
    | "missing"
    | "non-integer"
    | "type"
  readonly message: string
}> {}

/**
 * Raised when expression evaluation or a generated update violates the
 * declared finite model.
 *
 * @category errors
 * @since 0.31.0
 */
export class StrongExecutionError extends Data.TaggedError("EffectMachineTlaStrongExecutionError")<{
  readonly path: string
  readonly reason: "event-path" | "expression-type" | "out-of-domain" | "unknown-event" | "unknown-variable"
  readonly message: string
}> {}

const defaultBudgets = { maxStates: 10_000, maxInputs: 30, maxTransitions: 300_000 } as const

const fail = (path: string, reason: StrongModelError["reason"], message: string): never => {
  throw new StrongModelError({ path, reason, message })
}

const validateName = (path: string, value: string): void => {
  if (value.trim().length === 0 || value.includes("\u0000")) {
    fail(path, "empty", `Expected ${path} to be a non-empty portable name`)
  }
}

const validateUnique = (path: string, values: ReadonlyArray<string>): void => {
  const seen = new Set<string>()
  for (const value of values) {
    validateName(`${path}[${JSON.stringify(value)}]`, value)
    if (seen.has(value)) fail(path, "duplicate", `Duplicate ${path} entry ${JSON.stringify(value)}`)
    seen.add(value)
  }
}

const validateScalar: (path: string, value: unknown) => asserts value is FiniteScalar = (path, value) => {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) fail(path, "non-integer", `Expected a safe integer at ${path}`)
    return
  }
  if (typeof value !== "string" && typeof value !== "boolean") {
    fail(path, "type", `Expected a string, boolean, or safe integer at ${path}`)
  }
}

const expressionChildren = (expression: StrongExpression): ReadonlyArray<StrongExpression> => {
  switch (expression._tag) {
    case "Literal":
    case "Variable":
    case "Event":
      return []
    case "Not":
      return [expression.value]
    case "If":
      return [expression.condition, expression.whenTrue, expression.whenFalse]
    default:
      return [expression.left, expression.right]
  }
}

const validateExpression = (
  expression: StrongExpression,
  variables: ReadonlySet<string>,
  allowEvent: boolean,
  path: string
): void => {
  if (typeof expression !== "object" || expression === null || typeof expression._tag !== "string") {
    fail(path, "expression", `Expected a declarative expression at ${path}`)
  }
  switch (expression._tag) {
    case "Literal":
      validateScalar(`${path}.value`, expression.value)
      break
    case "Variable":
      if (!variables.has(expression.name)) {
        fail(path, "missing", `Expression references unknown variable ${JSON.stringify(expression.name)}`)
      }
      break
    case "Event":
      if (!allowEvent) fail(path, "expression", "Invariant expressions cannot reference an event payload")
      for (const [index, segment] of expression.path.entries()) {
        if (segment.length === 0) fail(`${path}.path[${index}]`, "empty", "Event path segments must be non-empty")
      }
      break
    case "Not":
    case "And":
    case "Or":
    case "Equal":
    case "NotEqual":
    case "LessThan":
    case "LessThanOrEqual":
    case "GreaterThan":
    case "GreaterThanOrEqual":
    case "Add":
    case "Subtract":
    case "If":
      break
    default:
      fail(path, "expression", `Unsupported expression tag ${(expression as { readonly _tag: string })._tag}`)
  }
  for (const [index, child] of expressionChildren(expression).entries()) {
    validateExpression(child, variables, allowEvent, `${path}.${index}`)
  }
}

const multiplyWithinBudget = (left: number, right: number, budget: number): number => {
  if (left > Math.floor(budget / right)) return budget + 1
  return left * right
}

const resolveBudget = (name: keyof StrongModelBudgets, value: number | undefined): number => {
  const resolved = value ?? defaultBudgets[name]
  if (!Number.isSafeInteger(resolved) || resolved < 1) fail(`budgets.${name}`, "budget", `${name} must be positive`)
  return resolved
}

const unsafeResolveStrongModel = (model: StrongModel, budgets: StrongModelBudgets): ResolvedStrongModel => {
  validateName("name", model.name)
  if (model.controls.length === 0) fail("controls", "empty", "Strong verification requires a control state")
  if (model.events.length === 0) fail("events", "empty", "Strong verification requires a finite input")
  validateUnique("controls", model.controls)
  validateUnique("variables", model.variables.map(({ name }) => name))
  validateUnique("events", model.events.map(({ name }) => name))

  const maxStates = resolveBudget("maxStates", budgets.maxStates)
  const maxInputs = resolveBudget("maxInputs", budgets.maxInputs)
  const maxTransitions = resolveBudget("maxTransitions", budgets.maxTransitions)
  const controls = [...model.controls].sort()
  const variables = [...model.variables].sort((left, right) => left.name.localeCompare(right.name)).map((variable) => {
    if (variable.values.length === 0) fail(`variables.${variable.name}`, "empty", "Variable domain must be non-empty")
    const values = variable.values.map((value, index) => {
      validateScalar(`variables.${variable.name}.values[${index}]`, value)
      return value
    })
    const type = typeof values[0]
    if (values.some((value) => typeof value !== type)) {
      fail(`variables.${variable.name}`, "type", "A variable domain must contain one scalar type")
    }
    return { name: variable.name, values: [...new Map(values.map((value) => [stringify(value), value])).values()] }
  })
  const variableNames = new Set(variables.map(({ name }) => name))

  const events = [...model.events].sort((left, right) => left.name.localeCompare(right.name)).map((event) => {
    if (event.payloads.length === 0) fail(`events.${event.name}`, "empty", "Event payload domain must be non-empty")
    const payloads = [...new Map(event.payloads.map((payload) => {
      const portable = unsafeCanonicalize(payload)
      return [stringify(portable), portable] as const
    })).values()].sort((left, right) => stringify(left).localeCompare(stringify(right)))
    return { name: event.name, payloads }
  })
  const eventNames = new Set(events.map(({ name }) => name))
  const inputs = events.flatMap((event, eventIndex) =>
    event.payloads.map((payload, payloadIndex) => ({
      action: event.name,
      payload,
      label: `Input_${eventIndex}_${payloadIndex}`
    }))
  )

  if (!controls.includes(model.initial.control)) {
    fail("initial.control", "initial", `Unknown initial control ${JSON.stringify(model.initial.control)}`)
  }
  const initialValues: Record<string, FiniteScalar> = {}
  for (const variable of variables) {
    if (!(variable.name in model.initial.values)) {
      fail(`initial.values.${variable.name}`, "initial", `Missing initial value for ${variable.name}`)
    }
    const value = model.initial.values[variable.name]
    validateScalar(`initial.values.${variable.name}`, value)
    if (!variable.values.some((candidate) => Object.is(candidate, value))) {
      fail(`initial.values.${variable.name}`, "initial", `Initial value for ${variable.name} is outside its domain`)
    }
    initialValues[variable.name] = value
  }
  const unexpectedInitial = Object.keys(model.initial.values).filter((name) => !variableNames.has(name))
  if (unexpectedInitial.length > 0) {
    fail("initial.values", "initial", `Unexpected initial variables: ${unexpectedInitial.join(", ")}`)
  }

  const transitionKeys = new Set<string>()
  const transitions = [...model.transitions].sort((left, right) =>
    left.source.localeCompare(right.source) || left.event.localeCompare(right.event)
  )
  for (const [index, transition] of transitions.entries()) {
    const path = `transitions[${index}]`
    if (!controls.includes(transition.source)) fail(`${path}.source`, "missing", "Unknown transition source")
    if (!eventNames.has(transition.event)) fail(`${path}.event`, "missing", "Unknown transition event")
    if (transition.target !== undefined && !controls.includes(transition.target)) {
      fail(`${path}.target`, "missing", "Unknown transition target")
    }
    const key = `${transition.source}\u0000${transition.event}`
    if (transitionKeys.has(key)) fail(path, "duplicate", "Only one transition is allowed per source and event")
    transitionKeys.add(key)
    if (transition.guard !== undefined) validateExpression(transition.guard, variableNames, true, `${path}.guard`)
    for (const [name, expression] of Object.entries(transition.updates ?? {})) {
      if (!variableNames.has(name)) fail(`${path}.updates.${name}`, "missing", `Unknown updated variable ${name}`)
      validateExpression(expression, variableNames, true, `${path}.updates.${name}`)
    }
  }

  const invariants = [...(model.invariants ?? [])].sort((left, right) => left.name.localeCompare(right.name))
  validateUnique("invariants", invariants.map(({ name }) => name))
  for (const [index, invariant] of invariants.entries()) {
    validateExpression(invariant.expression, variableNames, false, `invariants[${index}].expression`)
  }

  let stateEstimate = controls.length
  for (const variable of variables) {
    stateEstimate = multiplyWithinBudget(stateEstimate, variable.values.length, maxStates)
  }
  const inputEstimate = inputs.length
  const transitionEstimate = stateEstimate > maxStates
    ? maxTransitions + 1
    : multiplyWithinBudget(stateEstimate, inputEstimate, maxTransitions)
  if (stateEstimate > maxStates) fail("budgets.maxStates", "budget", `Typed state estimate exceeds ${maxStates}`)
  if (inputEstimate > maxInputs) fail("budgets.maxInputs", "budget", `Concrete input estimate exceeds ${maxInputs}`)
  if (transitionEstimate > maxTransitions) {
    fail("budgets.maxTransitions", "budget", `Transition estimate exceeds ${maxTransitions}`)
  }

  return {
    name: model.name,
    controls,
    variables,
    events,
    inputs,
    initial: { control: model.initial.control, values: initialValues },
    transitions,
    invariants,
    estimates: { states: stateEstimate, inputs: inputEstimate, transitions: transitionEstimate },
    budgets: { maxStates, maxInputs, maxTransitions }
  }
}

/**
 * Validates and deterministically resolves a strong finite model.
 *
 * @category constructors
 * @since 0.31.0
 */
export const resolveStrongModel = (
  model: StrongModel,
  budgets: StrongModelBudgets = {}
): Effect.Effect<ResolvedStrongModel, StrongModelError | PortableValueError> =>
  Effect.try({
    try: () => unsafeResolveStrongModel(model, budgets),
    catch: (cause) =>
      cause instanceof StrongModelError || cause instanceof PortableValueError
        ? cause
        : new StrongModelError({ path: "$", reason: "expression", message: String(cause) })
  })

const evaluateEventPath = (payload: PortableValue, path: ReadonlyArray<string>): FiniteScalar => {
  let current: PortableValue | undefined = payload
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment)
      current = Number.isSafeInteger(index) && index >= 0 ? current[index] : undefined
    } else if (typeof current === "object" && current !== null) {
      current = (current as Readonly<Record<string, PortableValue>>)[segment]
    } else {
      current = undefined
    }
    if (current === undefined) {
      throw new StrongExecutionError({
        path: `event.${path.join(".")}`,
        reason: "event-path",
        message: `Event payload has no portable scalar at ${path.join(".")}`
      })
    }
  }
  if (typeof current !== "boolean" && typeof current !== "string" && typeof current !== "number") {
    throw new StrongExecutionError({
      path: `event.${path.join(".")}`,
      reason: "event-path",
      message: `Event path ${path.join(".")} did not resolve to a finite scalar`
    })
  }
  return current
}

const expectBoolean = (path: string, value: FiniteScalar): boolean => {
  if (typeof value !== "boolean") {
    throw new StrongExecutionError({ path, reason: "expression-type", message: `Expected boolean at ${path}` })
  }
  return value
}

const expectInteger = (path: string, value: FiniteScalar): number => {
  if (typeof value !== "number") {
    throw new StrongExecutionError({ path, reason: "expression-type", message: `Expected integer at ${path}` })
  }
  return value
}

const compare = (path: string, left: FiniteScalar, right: FiniteScalar): number => {
  if (typeof left !== typeof right || typeof left === "boolean" || typeof right === "boolean") {
    throw new StrongExecutionError({
      path,
      reason: "expression-type",
      message: `Expected comparable values of the same type at ${path}`
    })
  }
  return left < right ? -1 : left > right ? 1 : 0
}

/** @internal */
export const unsafeEvaluateStrongExpression = (
  expression: StrongExpression,
  state: StrongState,
  input: StrongInput | undefined,
  path = "expression"
): FiniteScalar => {
  switch (expression._tag) {
    case "Literal":
      return expression.value
    case "Variable": {
      const value = state.values[expression.name]
      if (value === undefined) {
        throw new StrongExecutionError({
          path,
          reason: "unknown-variable",
          message: `Unknown variable ${expression.name}`
        })
      }
      return value
    }
    case "Event":
      if (input === undefined) {
        throw new StrongExecutionError({ path, reason: "event-path", message: "No event is available" })
      }
      return evaluateEventPath(input.payload, expression.path)
    case "Not":
      return !expectBoolean(
        `${path}.value`,
        unsafeEvaluateStrongExpression(expression.value, state, input, `${path}.value`)
      )
    case "And": {
      const left = expectBoolean(
        `${path}.left`,
        unsafeEvaluateStrongExpression(expression.left, state, input, `${path}.left`)
      )
      return left &&
        expectBoolean(`${path}.right`, unsafeEvaluateStrongExpression(expression.right, state, input, `${path}.right`))
    }
    case "Or": {
      const left = expectBoolean(
        `${path}.left`,
        unsafeEvaluateStrongExpression(expression.left, state, input, `${path}.left`)
      )
      return left ||
        expectBoolean(`${path}.right`, unsafeEvaluateStrongExpression(expression.right, state, input, `${path}.right`))
    }
    case "Equal":
    case "NotEqual": {
      const equal = Object.is(
        unsafeEvaluateStrongExpression(expression.left, state, input, `${path}.left`),
        unsafeEvaluateStrongExpression(expression.right, state, input, `${path}.right`)
      )
      return expression._tag === "Equal" ? equal : !equal
    }
    case "LessThan":
    case "LessThanOrEqual":
    case "GreaterThan":
    case "GreaterThanOrEqual": {
      const relation = compare(
        path,
        unsafeEvaluateStrongExpression(expression.left, state, input, `${path}.left`),
        unsafeEvaluateStrongExpression(expression.right, state, input, `${path}.right`)
      )
      if (expression._tag === "LessThan") return relation < 0
      if (expression._tag === "LessThanOrEqual") return relation <= 0
      if (expression._tag === "GreaterThan") return relation > 0
      return relation >= 0
    }
    case "Add":
    case "Subtract": {
      const left = expectInteger(
        `${path}.left`,
        unsafeEvaluateStrongExpression(expression.left, state, input, `${path}.left`)
      )
      const right = expectInteger(
        `${path}.right`,
        unsafeEvaluateStrongExpression(expression.right, state, input, `${path}.right`)
      )
      const value = expression._tag === "Add" ? left + right : left - right
      if (!Number.isSafeInteger(value)) {
        throw new StrongExecutionError({ path, reason: "expression-type", message: `Integer overflow at ${path}` })
      }
      return value
    }
    case "If":
      return unsafeEvaluateStrongExpression(
        expectBoolean(
            `${path}.condition`,
            unsafeEvaluateStrongExpression(expression.condition, state, input, `${path}.condition`)
          )
          ? expression.whenTrue
          : expression.whenFalse,
        state,
        input,
        path
      )
  }
}

const transitionFor = (
  model: ResolvedStrongModel,
  state: StrongState,
  input: StrongInput
): StrongTransition | undefined =>
  model.transitions.find((transition) => transition.source === state.control && transition.event === input.action)

/** @internal */
export const unsafeStepStrongModel = (
  model: ResolvedStrongModel,
  state: StrongState,
  input: StrongInput,
  checkDomain: boolean
): StrongState => {
  const transition = transitionFor(model, state, input)
  if (transition === undefined) return state
  if (
    transition.guard !== undefined &&
    !expectBoolean("transition.guard", unsafeEvaluateStrongExpression(transition.guard, state, input))
  ) return state

  const values: Record<string, FiniteScalar> = { ...state.values }
  for (const [name, expression] of Object.entries(transition.updates ?? {})) {
    values[name] = unsafeEvaluateStrongExpression(expression, state, input, `updates.${name}`)
  }
  const next = { control: transition.target ?? state.control, values }
  if (checkDomain) {
    for (const variable of model.variables) {
      if (!variable.values.some((value) => Object.is(value, next.values[variable.name]))) {
        throw new StrongExecutionError({
          path: `values.${variable.name}`,
          reason: "out-of-domain",
          message: `Transition ${state.control}/${input.action} produced an out-of-domain value for ${variable.name}`
        })
      }
    }
  }
  return next
}

/**
 * Evaluates one strong-model transition with typed validation failures.
 *
 * @category verification
 * @since 0.31.0
 */
export const stepStrongModel = (
  model: ResolvedStrongModel,
  state: StrongState,
  input: StrongInput
): Effect.Effect<StrongState, StrongExecutionError> =>
  Effect.try({
    try: () => unsafeStepStrongModel(model, state, input, true),
    catch: (cause) =>
      cause instanceof StrongExecutionError
        ? cause
        : new StrongExecutionError({ path: "$", reason: "expression-type", message: String(cause) })
  })

/**
 * Checks the planner interpreter is closed over every reachable state before
 * any callbacks are installed in Effect Machine.
 *
 * @category verification
 * @since 0.31.0
 */
export const assertStrongModelClosed = (
  model: ResolvedStrongModel
): Effect.Effect<number, StrongExecutionError> =>
  Effect.try({
    try: () => {
      const seen = new Set<string>()
      const queue: Array<StrongState> = [model.initial]
      while (queue.length > 0) {
        const state = queue.shift()!
        const key = stringify(unsafeCanonicalize(state))
        if (seen.has(key)) continue
        seen.add(key)
        for (const input of model.inputs) {
          const next = unsafeStepStrongModel(model, state, input, true)
          const nextKey = stringify(unsafeCanonicalize(next))
          if (!seen.has(nextKey)) queue.push(next)
        }
      }
      return seen.size
    },
    catch: (cause) =>
      cause instanceof StrongExecutionError
        ? cause
        : new StrongExecutionError({ path: "$", reason: "expression-type", message: String(cause) })
  })
