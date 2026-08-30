/**
 * Effect Machine backend for the strong finite subset.
 *
 * @since 0.31.0
 */

import { Machine } from "@typeonce/effect-machine"
import { MachineTest } from "@typeonce/effect-machine/testing"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { CanonicalGraph } from "./Graph.js"
import { verifyExploration } from "./Observational.js"
import {
  assertStrongModelClosed,
  type FiniteScalar,
  type ResolvedStrongModel,
  type StrongState,
  unsafeStepStrongModel
} from "./StrongModel.js"
import { strongInputMaterial, strongModelMaterial, strongStateKey } from "./StrongTla.js"

class PlannerState extends Schema.TaggedClass<PlannerState>("EffectMachineTlaPlannerState")("PlannerState", {
  control: Schema.String,
  values: Schema.Unknown
}) {}

class PlannerInput extends Schema.TaggedClass<PlannerInput>("EffectMachineTlaPlannerInput")("PlannerInput", {
  action: Schema.String,
  payload: Schema.Unknown
}) {}

const PlannerStates = Machine.states({ state: PlannerState })

const stateValue = (state: PlannerState): StrongState => ({
  control: state.control,
  values: state.values as Readonly<Record<string, FiniteScalar>>
})

const makePlannerMachine = (model: ResolvedStrongModel) => {
  const inputs = new Map(model.inputs.map((input) => [`${input.action}\u0000${JSON.stringify(input.payload)}`, input]))
  return Machine.make({
    states: PlannerStates.states,
    events: Machine.events(PlannerInput),
    initial: (to) =>
      to.state().resolve(({ target }) =>
        target.decoded(new PlannerState({ control: model.initial.control, values: model.initial.values }))
      )
  }).handle({
    state: {
      on: {
        PlannerInput: (to) =>
          to.branches({
            transitioned: { target: to.full.state() },
            stuttered: { target: to.none }
          }).resolve(({ event, select, state }) => {
            const current = stateValue(state)
            const input = inputs.get(`${event.action}\u0000${JSON.stringify(event.payload)}`)
            if (input === undefined) return select.stuttered()
            const next = unsafeStepStrongModel(model, current, input, true)
            return strongStateKey(current) === strongStateKey(next)
              ? select.stuttered()
              : select.transitioned.decoded(new PlannerState({ control: next.control, values: next.values }))
          })
      }
    }
  })
}

/**
 * Raised when the generated Effect Machine backend cannot produce a complete
 * finite graph.
 *
 * @category errors
 * @since 0.31.0
 */
export class StrongPlannerError extends Data.TaggedError("EffectMachineTlaStrongPlannerError")<{
  readonly reason: "closure" | "exploration" | "truncated"
  readonly message: string
  readonly cause: unknown
}> {}

/**
 * Complete graph evidence produced by the real Effect Machine planner.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongPlannerResult {
  readonly graph: CanonicalGraph
  readonly reachableStates: number
}

/**
 * Generates a single-state Effect Machine shell whose transition resolver
 * executes the declarative strong IR, then exhaustively explores it through
 * `MachineTest.explore`.
 *
 * @category verification
 * @since 0.31.0
 */
export const exploreStrongPlanner = (
  model: ResolvedStrongModel,
  backendVersion: string
): Effect.Effect<StrongPlannerResult, StrongPlannerError> =>
  Effect.gen(function*() {
    const reachableStates = yield* assertStrongModelClosed(model).pipe(
      Effect.mapError((cause) =>
        new StrongPlannerError({
          reason: "closure",
          message: cause.message,
          cause
        })
      )
    )
    const machine = makePlannerMachine(model)
    const events = model.inputs.map((input) => new PlannerInput({ action: input.action, payload: input.payload }))
    const result = yield* verifyExploration(
      MachineTest.explore(machine, {
        events: () => events,
        stateKey: ({ snapshot }) => strongStateKey(stateValue(snapshot.value)),
        limits: {
          maxDepth: model.estimates.states,
          maxStates: model.estimates.states,
          maxTransitions: model.estimates.transitions
        }
      }),
      {
        backend: { name: "@typeonce/effect-machine", version: backendVersion },
        machine: strongModelMaterial(model),
        domain: {
          stateEstimate: model.estimates.states,
          inputs: model.inputs.map(strongInputMaterial)
        },
        state: ({ node }) => stateValue(node.snapshot.value),
        action: ({ edge }) => ({ action: edge.event.action, payload: edge.event.payload })
      }
    ).pipe(
      Effect.mapError((cause) =>
        new StrongPlannerError({
          reason: "exploration",
          message: String(cause),
          cause
        })
      )
    )
    if (result.certificate.completeness._tag === "Truncated") {
      return yield* new StrongPlannerError({
        reason: "truncated",
        message: `Generated planner exploration truncated: ${result.certificate.completeness.reasons.join(", ")}`,
        cause: result.certificate
      })
    }
    return { graph: result.graph, reachableStates }
  })
