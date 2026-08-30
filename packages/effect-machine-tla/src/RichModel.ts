/**
 * Serializable contracts for rich finite-statechart verification.
 *
 * @since 0.31.0
 */

import type { MachineTest } from "@typeonce/effect-machine/testing"
import * as Data from "effect/Data"
import { type PortableValue, unsafeCanonicalize } from "./Canonical.js"

/** A normalized value owned by one active finite-model state. */
export interface RichStateValue {
  readonly _tag: string
  readonly value: number
}

/** One completed state and its finite output. */
export interface RichCompletion {
  readonly path: string
  readonly output: string
}

/** A normalized shallow or deep history register. */
export interface RichHistoryRecord {
  readonly mode: "shallow" | "deep"
  readonly active: ReadonlyArray<string>
  readonly values: Readonly<Record<string, RichStateValue>>
}

/** Complete logical state used by all three rich-verification backends. */
export interface RichLogicalState {
  readonly activePaths: ReadonlyArray<string>
  readonly values: Readonly<Record<string, RichStateValue>>
  readonly completions: ReadonlyArray<RichCompletion>
  readonly history: Readonly<Record<string, RichHistoryRecord>>
  readonly status: "active" | "done"
  readonly output: string | null
}

/** One selected statechart branch retained in a microstep. */
export interface RichTransitionObservation {
  readonly source: string
  readonly trigger:
    | { readonly type: "event"; readonly event: string }
    | { readonly type: "always" | "done" | "choice" }
  readonly reenter: boolean
  readonly target: string | null
  readonly resolvedTarget: string | null
}

/** Observable internal work performed during one macrostep. */
export interface RichMicrostepObservation {
  readonly next: RichLogicalState
  readonly event: string
  readonly transitions: ReadonlyArray<RichTransitionObservation>
  readonly raisedEvents: ReadonlyArray<string>
  readonly exitPaths: ReadonlyArray<string>
  readonly entryPaths: ReadonlyArray<string>
  readonly changed: boolean
}

/** Edge evidence compared between the reference interpreter and planner. */
export interface RichStepObservation {
  readonly microsteps: ReadonlyArray<RichMicrostepObservation>
  readonly done: boolean
  readonly output: string | null
}

/** Startup evidence compared outside the steady-state relation. */
export interface RichStartupObservation {
  readonly startingState: RichLogicalState
  readonly initialEntryPaths: ReadonlyArray<string>
  readonly microsteps: ReadonlyArray<RichMicrostepObservation>
  readonly settledState: RichLogicalState
  readonly done: boolean
  readonly output: string | null
}

/** Serializable invariant expression evaluated over each finite logical state. */
export type RichPredicate =
  | { readonly _tag: "Active"; readonly path: string }
  | { readonly _tag: "Completed"; readonly path: string }
  | { readonly _tag: "Status"; readonly status: "active" | "done" }
  | {
    readonly _tag: "Value"
    readonly path: string
    readonly operator: "equal" | "notEqual" | "lessThan" | "lessThanOrEqual" | "greaterThan" | "greaterThanOrEqual"
    readonly value: number
  }
  | { readonly _tag: "Not"; readonly value: RichPredicate }
  | { readonly _tag: "And" | "Or"; readonly left: RichPredicate; readonly right: RichPredicate }

/** Named invariant checked over the explicit finite TLC relation. */
export interface RichInvariant {
  readonly name: string
  readonly predicate: RichPredicate
}

/** Constructors for the serializable rich-state invariant language. */
export const RichExpr = {
  active: (path: string): RichPredicate => ({ _tag: "Active", path }),
  completed: (path: string): RichPredicate => ({ _tag: "Completed", path }),
  status: (status: "active" | "done"): RichPredicate => ({ _tag: "Status", status }),
  value: (
    path: string,
    operator: Extract<RichPredicate, { readonly _tag: "Value" }>["operator"],
    value: number
  ): RichPredicate => ({ _tag: "Value", path, operator, value }),
  not: (value: RichPredicate): RichPredicate => ({ _tag: "Not", value }),
  and: (left: RichPredicate, right: RichPredicate): RichPredicate => ({ _tag: "And", left, right }),
  or: (left: RichPredicate, right: RichPredicate): RichPredicate => ({ _tag: "Or", left, right })
} as const

/** Hard limits for both planner and reference breadth-first exploration. */
export interface RichVerificationBudgets {
  readonly maxDepth?: number
  readonly maxStates?: number
  readonly maxTransitions?: number
}

/** Fully resolved exploration limits. */
export interface ResolvedRichVerificationBudgets {
  readonly maxDepth: number
  readonly maxStates: number
  readonly maxTransitions: number
}

/** Why a rich verification run could not establish its finite claim. */
export type RichTruncationReason = "depth" | "states" | "transitions"

/** Raised when the rich finite contract is structurally invalid. */
export class RichModelError extends Data.TaggedError("EffectMachineTlaRichModelError")<{
  readonly reason: "budget" | "invariant" | "model"
  readonly message: string
  readonly cause: unknown
}> {}

const defaults: ResolvedRichVerificationBudgets = {
  maxDepth: 1_000,
  maxStates: 1_000,
  maxTransitions: 10_000
}

const limit = (name: keyof ResolvedRichVerificationBudgets, value: number, minimum: number): number => {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RichModelError({
      reason: "budget",
      message: `${name} must be a safe integer greater than or equal to ${minimum}`,
      cause: value
    })
  }
  return value
}

/** Resolves and validates rich exploration limits. */
export const resolveRichBudgets = (
  budgets: RichVerificationBudgets = {}
): ResolvedRichVerificationBudgets => ({
  maxDepth: limit("maxDepth", budgets.maxDepth ?? defaults.maxDepth, 0),
  maxStates: limit("maxStates", budgets.maxStates ?? defaults.maxStates, 1),
  maxTransitions: limit("maxTransitions", budgets.maxTransitions ?? defaults.maxTransitions, 0)
})

/** Evaluates one serializable invariant over a normalized logical state. */
export const evaluateRichPredicate = (predicate: RichPredicate, state: RichLogicalState): boolean => {
  switch (predicate._tag) {
    case "Active":
      return state.activePaths.includes(predicate.path)
    case "Completed":
      return state.completions.some(({ path }) => path === predicate.path)
    case "Status":
      return state.status === predicate.status
    case "Value": {
      const actual = state.values[predicate.path]?.value
      if (actual === undefined) return false
      switch (predicate.operator) {
        case "equal":
          return actual === predicate.value
        case "notEqual":
          return actual !== predicate.value
        case "lessThan":
          return actual < predicate.value
        case "lessThanOrEqual":
          return actual <= predicate.value
        case "greaterThan":
          return actual > predicate.value
        case "greaterThanOrEqual":
          return actual >= predicate.value
      }
    }
    case "Not":
      return !evaluateRichPredicate(predicate.value, state)
    case "And":
      return evaluateRichPredicate(predicate.left, state) && evaluateRichPredicate(predicate.right, state)
    case "Or":
      return evaluateRichPredicate(predicate.left, state) || evaluateRichPredicate(predicate.right, state)
  }
}

const validatePredicate = (predicate: RichPredicate): void => {
  switch (predicate._tag) {
    case "Active":
    case "Completed":
      if (predicate.path.trim().length === 0) {
        throw new RichModelError({
          reason: "invariant",
          message: "Invariant paths must be non-empty",
          cause: predicate
        })
      }
      return
    case "Status":
      if (predicate.status !== "active" && predicate.status !== "done") {
        throw new RichModelError({ reason: "invariant", message: "Invariant status is invalid", cause: predicate })
      }
      return
    case "Value":
      if (
        predicate.path.trim().length === 0 || !Number.isSafeInteger(predicate.value) ||
        ![
          "equal",
          "notEqual",
          "lessThan",
          "lessThanOrEqual",
          "greaterThan",
          "greaterThanOrEqual"
        ].includes(predicate.operator)
      ) {
        throw new RichModelError({
          reason: "invariant",
          message: "Invariant value comparisons require a non-empty path and safe integer",
          cause: predicate
        })
      }
      return
    case "Not":
      validatePredicate(predicate.value)
      return
    case "And":
    case "Or":
      validatePredicate(predicate.left)
      validatePredicate(predicate.right)
      return
    default:
      throw new RichModelError({
        reason: "invariant",
        message: "Invariant contains an unsupported expression",
        cause: predicate
      })
  }
}

/** Validates names and shapes for TLC-checked rich invariants. */
export const validateRichInvariants = (invariants: ReadonlyArray<RichInvariant>): void => {
  const names = new Set<string>()
  for (const invariant of invariants) {
    if (invariant.name.trim().length === 0 || names.has(invariant.name)) {
      throw new RichModelError({
        reason: "invariant",
        message: `Invariant names must be non-empty and unique: ${JSON.stringify(invariant.name)}`,
        cause: invariant
      })
    }
    names.add(invariant.name)
    validatePredicate(invariant.predicate)
  }
}

/** Canonical material identifying a rich finite model and its invariants. */
export const richModelMaterial = (
  model: MachineTest.FiniteModel,
  invariants: ReadonlyArray<RichInvariant>
): PortableValue => unsafeCanonicalize({ model, invariants })
