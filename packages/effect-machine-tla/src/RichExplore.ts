/**
 * Independent and real-planner exploration for rich finite statecharts.
 *
 * @since 0.31.0
 */

import { Machine } from "@typeonce/effect-machine"
import { MachineTest } from "@typeonce/effect-machine/testing"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as EffectGraph from "effect/Graph"
import { stringify, unsafeCanonicalize } from "./Canonical.js"
import { type CanonicalGraph, unsafeMakeGraph } from "./Graph.js"
import type {
  ResolvedRichVerificationBudgets,
  RichCommandObservation,
  RichCompletion,
  RichHistoryRecord,
  RichLogicalState,
  RichMicrostepObservation,
  RichStartupObservation,
  RichStateValue,
  RichStepObservation,
  RichTransitionObservation,
  RichTruncationReason
} from "./RichModel.js"

type AnyMachine = Machine.Machine.Any

/** Completeness retained independently for each explored backend. */
export type RichExplorationCompleteness =
  | { readonly _tag: "Complete" }
  | { readonly _tag: "Truncated"; readonly reasons: ReadonlyArray<RichTruncationReason> }

/** A canonical graph plus startup and bounded-exploration evidence. */
export interface RichExplorationResult {
  readonly graph: CanonicalGraph
  readonly startup: RichStartupObservation
  readonly completeness: RichExplorationCompleteness
  readonly states: number
  readonly transitions: number
  readonly maxDepth: number
}

/** Raised when compilation, projection, exploration, or conformance fails. */
export class RichExplorationError extends Data.TaggedError("EffectMachineTlaRichExplorationError")<{
  readonly backend: "planner" | "reference"
  readonly reason: "compile" | "exploration" | "projection" | "conformance"
  readonly message: string
  readonly cause: unknown
}> {}

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {}

const describe = (value: unknown): string => {
  if (value instanceof Error) return value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const eventTag = (value: unknown): string => {
  if (typeof value === "string") return value
  if (Machine.isInitialEvent(value)) return "InitialEvent"
  const tag = record(value)._tag
  if (typeof tag !== "string") throw new Error("Expected a finite event with a string _tag")
  return tag
}

const stateValue = (value: unknown): RichStateValue => {
  const current = record(value)
  if (typeof current._tag !== "string" || !Number.isSafeInteger(current.value)) {
    throw new Error("Expected a finite state value with a string _tag and safe integer value")
  }
  return { _tag: current._tag, value: current.value as number }
}

const completions = (value: unknown): ReadonlyArray<RichCompletion> =>
  (Array.isArray(value) ? value : []).map((item) => {
    const current = record(item)
    if (typeof current.path !== "string" || typeof current.output !== "string") {
      throw new Error("Expected finite completion path and output strings")
    }
    return { path: current.path, output: current.output }
  }).sort((left, right) => left.path.localeCompare(right.path))

const valueRecord = (value: unknown): Readonly<Record<string, RichStateValue>> =>
  Object.fromEntries(
    Object.entries(record(value)).sort(([left], [right]) => left.localeCompare(right)).map(
      ([path, item]) => [path, stateValue(item)]
    )
  )

const history = (value: unknown): Readonly<Record<string, RichHistoryRecord>> =>
  Object.fromEntries(
    Object.entries(record(value)).sort(([left], [right]) => left.localeCompare(right)).map(
      ([path, item]) => {
        const current = record(item)
        if (current.mode !== "shallow" && current.mode !== "deep") {
          throw new Error(`Expected a finite history mode at ${path}`)
        }
        if (!Array.isArray(current.active) || current.active.some((active) => typeof active !== "string")) {
          throw new Error(`Expected finite history paths at ${path}`)
        }
        return [
          path,
          {
            mode: current.mode,
            active: (current.active as ReadonlyArray<string>).slice().sort(),
            values: valueRecord(current.values)
          } satisfies RichHistoryRecord
        ]
      }
    )
  )

const snapshotParts = (snapshot: unknown): {
  readonly activePaths: ReadonlyArray<string>
  readonly values: Readonly<Record<string, RichStateValue>>
} => {
  const activePaths: Array<string> = []
  const values: Record<string, RichStateValue> = {}
  const visit = (value: unknown): void => {
    const current = record(value)
    if (typeof current.path === "string") {
      activePaths.push(current.path)
      values[current.path] = stateValue(current.value)
    }
    if (current.state !== undefined) visit(current.state)
    for (const child of Object.values(record(current.states))) visit(child)
  }
  visit(snapshot)
  return { activePaths, values }
}

const plannerState = (
  snapshot: unknown,
  status: "active" | "done",
  output: unknown,
  configuration?: ReadonlyArray<string>
): RichLogicalState => {
  const parts = snapshotParts(snapshot)
  const current = record(snapshot)
  if (status === "done" && typeof output !== "string") throw new Error("Expected a finite terminal output string")
  return {
    activePaths: configuration?.slice() ?? parts.activePaths,
    values: parts.values,
    completions: completions(current.completed),
    history: history(current.history),
    status,
    output: status === "done" ? output as string : null
  }
}

const referenceState = (
  state: MachineTest.ReferenceState,
  forceActive = false
): RichLogicalState => ({
  activePaths: state.activePaths.slice(),
  values: valueRecord(state.values),
  completions: completions(state.completions),
  history: history(state.history),
  status: forceActive ? "active" : state.status,
  output: !forceActive && state.status === "done" ? state.output ?? null : null
})

const transition = (value: unknown): RichTransitionObservation => {
  const current = record(value)
  const trigger = record(current.trigger)
  if (typeof current.source !== "string" || typeof trigger.type !== "string") {
    throw new Error("Expected a finite retained transition")
  }
  let normalizedTrigger: RichTransitionObservation["trigger"] | undefined
  if (trigger.type === "event" && typeof trigger.event === "string") {
    normalizedTrigger = { type: "event", event: trigger.event }
  } else if (trigger.type === "always" || trigger.type === "done" || trigger.type === "choice") {
    normalizedTrigger = { type: trigger.type }
  }
  if (normalizedTrigger === undefined) throw new Error("Expected a finite transition trigger")
  return {
    source: current.source,
    trigger: normalizedTrigger,
    reenter: current.reenter === true,
    target: typeof current.target === "string" ? current.target : null,
    resolvedTarget: typeof current.resolvedTarget === "string" ? current.resolvedTarget : null
  }
}

const command = (value: unknown): RichCommandObservation => {
  const current = record(value)
  if (current._tag === "SendTo") {
    const target = current.target
    const child = typeof target === "string" ? target : record(target).id
    if (typeof child !== "string") throw new Error("Expected a finite send target")
    return { _tag: "SendTo", child, event: eventTag(current.event) }
  }
  if (current._tag === "Stop") {
    const target = current.child
    const child = typeof target === "string" ? target : record(target).id
    if (typeof child !== "string") throw new Error("Expected a finite stop target")
    return { _tag: "Stop", child }
  }
  throw new Error("Expected a finite child command")
}

const plannerMicrostep = (value: unknown): RichMicrostepObservation => {
  const current = record(value)
  return {
    next: plannerState(current.next, "active", null),
    event: eventTag(current.event),
    transitions: (Array.isArray(current.transitions) ? current.transitions : []).map(transition),
    commands: (Array.isArray(current.commands) ? current.commands : []).map(command),
    raisedEvents: (Array.isArray(current.raisedEvents) ? current.raisedEvents : []).map(eventTag),
    emittedEvents: (Array.isArray(current.emittedEvents) ? current.emittedEvents : []).map(eventTag),
    exitPaths: (Array.isArray(current.exitPaths) ? current.exitPaths : []).map(String),
    entryPaths: (Array.isArray(current.entryPaths) ? current.entryPaths : []).map(String),
    changed: current.changed === true
  }
}

const referenceTransition = (value: MachineTest.ReferenceTransition): RichTransitionObservation => ({
  source: value.source,
  trigger: value.trigger,
  reenter: value.reenter,
  target: value.target ?? null,
  resolvedTarget: value.resolvedTarget ?? null
})

const referenceMicrostep = (value: MachineTest.ReferenceMicrostep): RichMicrostepObservation => ({
  next: referenceState(value.next, true),
  event: value.event,
  transitions: value.transitions.map(referenceTransition),
  commands: value.commands.slice(),
  raisedEvents: value.raisedEvents.slice(),
  emittedEvents: value.emittedEvents.slice(),
  exitPaths: value.exitPaths.slice(),
  entryPaths: value.entryPaths.slice(),
  changed: value.changed
})

const finalPlan = (trace: MachineTest.Trace<AnyMachine>): Readonly<Record<string, unknown>> =>
  record(trace.steps.at(-1)?.plan ?? trace.initial.plan)

const plannerTraceState = (trace: MachineTest.Trace<AnyMachine>): RichLogicalState => {
  const plan = finalPlan(trace)
  return plannerState(trace.final, plan.done === true ? "done" : "active", plan.output, trace.finalConfiguration)
}

const plannerStep = (value: MachineTest.TraceStep<AnyMachine>): RichStepObservation => {
  const plan = record(value.plan)
  return {
    microsteps: (Array.isArray(plan.microsteps) ? plan.microsteps : []).map(plannerMicrostep),
    commands: (Array.isArray(plan.commands) ? plan.commands : []).map(command),
    emittedEvents: (Array.isArray(plan.emittedEvents) ? plan.emittedEvents : []).map(eventTag),
    done: plan.done === true,
    output: plan.done === true ? plan.output as string : null
  }
}

const referenceStep = (value: MachineTest.ReferenceStep): RichStepObservation => ({
  microsteps: value.microsteps.map(referenceMicrostep),
  commands: value.commands.slice(),
  emittedEvents: value.emittedEvents.slice(),
  done: value.done,
  output: value.done ? value.output ?? null : null
})

const plannerStartup = (trace: MachineTest.Trace<AnyMachine>): RichStartupObservation => {
  const plan = record(trace.initial.plan)
  return {
    startingState: plannerState(trace.initial.startingState, "active", null, trace.initial.startingConfiguration),
    initialEntryPaths: trace.initial.initialEntryPaths.map(String),
    microsteps: (Array.isArray(plan.microsteps) ? plan.microsteps : []).map(plannerMicrostep),
    commands: (Array.isArray(plan.commands) ? plan.commands : []).map(command),
    emittedEvents: (Array.isArray(plan.emittedEvents) ? plan.emittedEvents : []).map(eventTag),
    settledState: plannerState(
      plan.state,
      plan.done === true ? "done" : "active",
      plan.output,
      trace.initial.configuration
    ),
    done: plan.done === true,
    output: plan.done === true ? plan.output as string : null
  }
}

const referenceStartup = (value: MachineTest.ReferenceInitialStep): RichStartupObservation => ({
  startingState: referenceState(value.startingState),
  initialEntryPaths: value.initialEntryPaths.slice(),
  microsteps: value.microsteps.map(referenceMicrostep),
  commands: value.commands.slice(),
  emittedEvents: value.emittedEvents.slice(),
  settledState: referenceState(value.state),
  done: value.done,
  output: value.done ? value.output ?? null : null
})

const stateKey = (state: RichLogicalState): string => stringify(unsafeCanonicalize(state))

/** Explores the compiled machine and verifies every shortest trace against the independent interpreter. */
export const exploreRichPlanner = (
  model: MachineTest.FiniteModel,
  budgets: ResolvedRichVerificationBudgets
): Effect.Effect<RichExplorationResult, RichExplorationError> =>
  Effect.gen(function*() {
    const machine = yield* Effect.try({
      try: () => MachineTest.compileModel(model),
      catch: (cause) =>
        new RichExplorationError({ backend: "planner", reason: "compile", message: String(cause), cause })
    })
    const events = model.events.map((_tag) => ({ _tag }))
    const exploration = MachineTest.explore(machine, {
      events: () => events,
      stateKey: ({ trace }) => stateKey(plannerTraceState(trace)),
      limits: budgets
    }) as Effect.Effect<MachineTest.Exploration<AnyMachine, string>, unknown>
    const explored = yield* exploration.pipe(
      Effect.mapError((cause) =>
        new RichExplorationError({ backend: "planner", reason: "exploration", message: describe(cause), cause })
      )
    )
    const snapshot = EffectGraph.toSnapshot(explored.graph)
    const nodes = new Map(snapshot.nodes.map(({ data, index }) => [index, data]))
    const projected = new Map(snapshot.nodes.map(({ data, index }) => [index, plannerTraceState(data.trace)]))
    const at = (index: number) => {
      const value = projected.get(index)
      if (value === undefined) throw new Error(`Planner graph references missing node ${index}`)
      return value
    }
    const graph = yield* Effect.try({
      try: () =>
        unsafeMakeGraph({
          initial: [at(explored.start)],
          states: [...projected.values()],
          edges: snapshot.edges.map(({ data, source, target }) => ({
            source: at(source),
            target: at(target),
            action: { event: eventTag(data.event) },
            observation: plannerStep(data.step)
          }))
        }),
      catch: (cause) =>
        new RichExplorationError({ backend: "planner", reason: "projection", message: String(cause), cause })
    })
    const start = nodes.get(explored.start)
    if (start === undefined) {
      return yield* new RichExplorationError({
        backend: "planner",
        reason: "projection",
        message: "Planner exploration omitted its start node",
        cause: explored.start
      })
    }
    return {
      graph,
      startup: plannerStartup(start.trace),
      completeness: explored.completeness._tag === "Complete"
        ? { _tag: "Complete" }
        : { _tag: "Truncated", reasons: explored.completeness.reasons },
      states: explored.stats.states,
      transitions: explored.stats.plannedTransitions,
      maxDepth: explored.stats.maxDepth
    }
  })

interface ReferenceNode {
  readonly state: RichLogicalState
  readonly events: ReadonlyArray<string>
  readonly depth: number
}

/** Exhaustively explores the independent finite-model interpreter. */
export const exploreRichReference = (
  model: MachineTest.FiniteModel,
  budgets: ResolvedRichVerificationBudgets
): Effect.Effect<RichExplorationResult, RichExplorationError> =>
  Effect.try({
    try: () => {
      const initialTrace = MachineTest.interpretModel(model, [])
      const initialState = referenceState(initialTrace.final)
      const nodes: Array<ReferenceNode> = [{ state: initialState, events: [], depth: 0 }]
      const byState = new Map([[stateKey(initialState), 0]])
      const edges: Array<{
        readonly source: number
        readonly target: number
        readonly event: string
        readonly observation: RichStepObservation
      }> = []
      const reasons = new Set<RichTruncationReason>()
      let transitions = 0
      let cursor = 0
      let halted = false

      while (cursor < nodes.length && !halted) {
        const sourceIndex = cursor
        const source = nodes[cursor++]!
        if (source.depth >= budgets.maxDepth) {
          reasons.add("depth")
          continue
        }
        for (const event of model.events) {
          if (transitions >= budgets.maxTransitions) {
            reasons.add("transitions")
            halted = true
            break
          }
          const events = [...source.events, event]
          const trace = MachineTest.interpretModel(model, events)
          const state = referenceState(trace.final)
          const key = stateKey(state)
          let target = byState.get(key)
          if (target === undefined) {
            if (nodes.length >= budgets.maxStates) {
              reasons.add("states")
              halted = true
              break
            }
            target = nodes.length
            byState.set(key, target)
            nodes.push({ state, events, depth: source.depth + 1 })
          }
          const step = trace.steps.at(-1)
          if (step === undefined) throw new Error("Reference exploration omitted the delivered event step")
          transitions += 1
          edges.push({ source: sourceIndex, target, event, observation: referenceStep(step) })
        }
      }

      const graph = unsafeMakeGraph({
        initial: [initialState],
        states: nodes.map(({ state }) => state),
        edges: edges.map(({ event, observation, source, target }) => ({
          source: nodes[source]!.state,
          target: nodes[target]!.state,
          action: { event },
          observation
        }))
      })
      return {
        graph,
        startup: referenceStartup(initialTrace.initial),
        completeness: reasons.size === 0
          ? { _tag: "Complete" as const }
          : {
            _tag: "Truncated" as const,
            reasons: (["depth", "states", "transitions"] as const).filter((reason) => reasons.has(reason))
          },
        states: nodes.length,
        transitions,
        maxDepth: nodes.reduce((maximum, node) => Math.max(maximum, node.depth), 0)
      }
    },
    catch: (cause) =>
      cause instanceof RichExplorationError
        ? cause
        : new RichExplorationError({ backend: "reference", reason: "exploration", message: String(cause), cause })
  })
