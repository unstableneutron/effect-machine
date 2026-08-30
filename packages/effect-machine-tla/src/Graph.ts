/**
 * Canonical finite graph construction and exact comparison.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { hash, type PortableValue, PortableValueError, stringify, unsafeCanonicalize } from "./Canonical.js"

/**
 * One canonical finite state.
 *
 * @category models
 * @since 0.31.0
 */
export interface CanonicalState {
  readonly id: string
  readonly value: PortableValue
}

/**
 * One labeled edge in a canonical finite graph.
 *
 * @category models
 * @since 0.31.0
 */
export interface CanonicalEdge {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly action: PortableValue
  readonly observation: PortableValue | undefined
}

/**
 * A deterministic finite state graph.
 *
 * @category models
 * @since 0.31.0
 */
export interface CanonicalGraph {
  readonly initial: ReadonlyArray<string>
  readonly states: ReadonlyArray<CanonicalState>
  readonly edges: ReadonlyArray<CanonicalEdge>
  readonly hash: string
}

/**
 * One edge before portable encoding.
 *
 * @category models
 * @since 0.31.0
 */
export interface GraphEdgeInput {
  readonly source: unknown
  readonly target: unknown
  readonly action: unknown
  readonly observation?: unknown
}

/**
 * Input used to construct a canonical graph.
 *
 * @category models
 * @since 0.31.0
 */
export interface GraphInput {
  readonly initial: ReadonlyArray<unknown>
  readonly states: ReadonlyArray<unknown>
  readonly edges: ReadonlyArray<GraphEdgeInput>
}

/**
 * Raised when graph structure is inconsistent after portable encoding.
 *
 * @category errors
 * @since 0.31.0
 */
export class GraphValidationError extends Data.TaggedError("EffectMachineTlaGraphValidationError")<{
  readonly reason: "empty-initial" | "missing-initial" | "missing-source" | "missing-target"
  readonly reference?: string
  readonly message: string
}> {}

const stateId = (value: PortableValue): string => stringify(value)

const edgeId = (
  source: string,
  target: string,
  action: PortableValue,
  observation: PortableValue | undefined
): string =>
  stringify(unsafeCanonicalize({
    action,
    observation: observation ?? null,
    source,
    target
  }))

const graphMaterial = (
  initial: ReadonlyArray<string>,
  states: ReadonlyArray<CanonicalState>,
  edges: ReadonlyArray<CanonicalEdge>
): PortableValue => ({
  initial,
  states: states.map(({ id }) => id),
  edges: edges.map(({ id }) => id)
})

/** @internal */
export const unsafeMakeGraph = (input: GraphInput): CanonicalGraph => {
  const statesById = new Map<string, PortableValue>()
  for (const inputState of input.states) {
    const value = unsafeCanonicalize(inputState)
    statesById.set(stateId(value), value)
  }

  if (input.initial.length === 0) {
    throw new GraphValidationError({ reason: "empty-initial", message: "A finite graph requires an initial state" })
  }
  const initial = [...new Set(input.initial.map((value) => stateId(unsafeCanonicalize(value))))].sort()
  for (const id of initial) {
    if (!statesById.has(id)) {
      throw new GraphValidationError({
        reason: "missing-initial",
        reference: id,
        message: `Initial state ${id} is absent from the graph`
      })
    }
  }

  const edgesById = new Map<string, CanonicalEdge>()
  for (const inputEdge of input.edges) {
    const source = stateId(unsafeCanonicalize(inputEdge.source))
    const target = stateId(unsafeCanonicalize(inputEdge.target))
    if (!statesById.has(source)) {
      throw new GraphValidationError({
        reason: "missing-source",
        reference: source,
        message: `Edge source ${source} is absent from the graph`
      })
    }
    if (!statesById.has(target)) {
      throw new GraphValidationError({
        reason: "missing-target",
        reference: target,
        message: `Edge target ${target} is absent from the graph`
      })
    }
    const action = unsafeCanonicalize(inputEdge.action)
    const observation = "observation" in inputEdge ? unsafeCanonicalize(inputEdge.observation) : undefined
    const id = edgeId(source, target, action, observation)
    edgesById.set(id, { id, source, target, action, observation })
  }

  const states = [...statesById].map(([id, value]) => ({ id, value })).sort((left, right) =>
    left.id.localeCompare(right.id)
  )
  const edges = [...edgesById.values()].sort((left, right) => left.id.localeCompare(right.id))
  return {
    initial,
    states,
    edges,
    hash: hash(graphMaterial(initial, states, edges))
  }
}

/**
 * Constructs a validated, deterministically ordered finite graph.
 *
 * @category constructors
 * @since 0.31.0
 */
export const makeGraph = (
  input: GraphInput
): Effect.Effect<CanonicalGraph, PortableValueError | GraphValidationError> =>
  Effect.try({
    try: () => unsafeMakeGraph(input),
    catch: (cause) =>
      cause instanceof PortableValueError || cause instanceof GraphValidationError
        ? cause
        : new GraphValidationError({ reason: "missing-source", message: String(cause) })
  })

/**
 * Exact set differences between two canonical graphs.
 *
 * @category models
 * @since 0.31.0
 */
export interface GraphDifference {
  readonly missingInitial: ReadonlyArray<string>
  readonly unexpectedInitial: ReadonlyArray<string>
  readonly missingStates: ReadonlyArray<string>
  readonly unexpectedStates: ReadonlyArray<string>
  readonly missingEdges: ReadonlyArray<string>
  readonly unexpectedEdges: ReadonlyArray<string>
}

/**
 * Result of exact initial-state, state, and labeled-edge comparison.
 *
 * @category models
 * @since 0.31.0
 */
export interface GraphComparison {
  readonly equivalent: boolean
  readonly expectedHash: string
  readonly actualHash: string
  readonly expectedStates: number
  readonly actualStates: number
  readonly expectedEdges: number
  readonly actualEdges: number
  readonly difference: GraphDifference
}

const subtract = (left: ReadonlyArray<string>, right: ReadonlySet<string>): ReadonlyArray<string> =>
  left.filter((value) => !right.has(value))

/**
 * Compares canonical graphs as exact sets of initial states, states, and
 * observed edges.
 *
 * @category verification
 * @since 0.31.0
 */
export const compareGraphs = (expected: CanonicalGraph, actual: CanonicalGraph): GraphComparison => {
  const expectedInitial = new Set(expected.initial)
  const actualInitial = new Set(actual.initial)
  const expectedStates = new Set(expected.states.map(({ id }) => id))
  const actualStates = new Set(actual.states.map(({ id }) => id))
  const expectedEdges = new Set(expected.edges.map(({ id }) => id))
  const actualEdges = new Set(actual.edges.map(({ id }) => id))
  const difference: GraphDifference = {
    missingInitial: subtract(expected.initial, actualInitial),
    unexpectedInitial: subtract(actual.initial, expectedInitial),
    missingStates: subtract([...expectedStates], actualStates),
    unexpectedStates: subtract([...actualStates], expectedStates),
    missingEdges: subtract([...expectedEdges], actualEdges),
    unexpectedEdges: subtract([...actualEdges], expectedEdges)
  }
  return {
    equivalent: Object.values(difference).every((items) => items.length === 0),
    expectedHash: expected.hash,
    actualHash: actual.hash,
    expectedStates: expected.states.length,
    actualStates: actual.states.length,
    expectedEdges: expected.edges.length,
    actualEdges: actual.edges.length,
    difference
  }
}
