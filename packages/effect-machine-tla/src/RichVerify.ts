/**
 * Triple-backend verification for rich finite Effect Machine statecharts.
 *
 * @since 0.31.0
 */

import { MachineTest } from "@typeonce/effect-machine/testing"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { hash, PortableValueError, stringify, unsafeCanonicalize } from "./Canonical.js"
import { parseTlcDot, type TlcDotError } from "./Dot.js"
import { compareGraphs, type GraphComparison, type GraphValidationError } from "./Graph.js"
import {
  exploreRichPlanner,
  exploreRichReference,
  type RichExplorationError,
  type RichExplorationResult
} from "./RichExplore.js"
import {
  resolveRichBudgets,
  type RichExternalOutcome,
  type RichInvariant,
  RichModelError,
  richModelMaterial,
  type RichVerificationBudgets,
  validateRichExternalOutcomes,
  validateRichInvariants
} from "./RichModel.js"
import { generateRichTla } from "./RichTla.js"
import { runTlc, type TlcRunError, type TlcRunOptions, type TlcRunResult } from "./Tlc.js"

/** Options for rich reference/planner/TLC verification. */
export interface RichVerificationOptions {
  readonly jar: string
  readonly plannerVersion: string
  readonly tlcVersion: string
  readonly java?: string
  readonly environment?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly maxDotBytes?: number
  readonly maxHeap?: string
  readonly budgets?: RichVerificationBudgets
  readonly invariants?: ReadonlyArray<RichInvariant>
  /** Finite Effect, timer, and child outcomes represented by public events. */
  readonly externalOutcomes?: ReadonlyArray<RichExternalOutcome>
  readonly workRoot?: string
  readonly keepArtifacts?: boolean
  readonly now?: () => Date
}

/** Bounded process evidence without embedding unbounded TLC output. */
export interface RichTlcEvidence {
  readonly exitCode: number
  readonly durationMs: number
  readonly outputSha256: string
  readonly outputExcerpt: string
}

/** Versioned certificate for reference, planner, and TLC agreement. */
export interface RichVerificationCertificate {
  readonly certificateVersion: 1
  readonly mode: "finite-rich-statechart-triple-check"
  readonly checkedAt: string
  readonly status: "equivalent" | "truncated" | "planner-mismatch" | "proof-failed" | "tlc-mismatch"
  readonly claim: "explicit-reference-relation-checked-by-tlc"
  readonly machineSha256: string
  readonly domainSha256: string
  readonly certificateSha256: string
  readonly backends: {
    readonly planner: { readonly name: "@typeonce/effect-machine"; readonly version: string }
    readonly reference: { readonly name: "MachineTest.interpretModel"; readonly version: string }
    readonly tlc: { readonly name: "TLC"; readonly version: string }
  }
  readonly semantics: readonly [
    "compound",
    "parallel",
    "history",
    "choice",
    "always",
    "completion",
    "raised-events",
    "commands",
    "emissions",
    "external-outcomes",
    "bounded-children"
  ]
  readonly environment: {
    readonly sha256: string
    readonly manifest: ReadonlyArray<RichExternalOutcome>
    readonly outcomes: number
    readonly effects: number
    readonly timers: number
    readonly children: number
  }
  readonly exploration: {
    readonly reference: Omit<RichExplorationResult, "graph" | "startup">
    readonly planner: Omit<RichExplorationResult, "graph" | "startup">
  }
  readonly startup: {
    readonly equivalent: boolean
    readonly referenceSha256: string
    readonly plannerSha256: string
  }
  readonly plannerReference: GraphComparison
  readonly proof: null | {
    readonly passed: boolean
    readonly invariants: ReadonlyArray<string>
    readonly evidence: RichTlcEvidence
  }
  readonly referenceTlc: null | (GraphComparison & { readonly evidence: RichTlcEvidence })
}

/** Full graph and certificate evidence from a rich verification run. */
export interface RichVerificationResult {
  readonly certificate: RichVerificationCertificate
  readonly reference: RichExplorationResult
  readonly planner: RichExplorationResult
  readonly tlcGraph: import("./Graph.js").CanonicalGraph | undefined
  readonly artifactDirectory: string | undefined
}

/** Raised for invalid options, artifact I/O, oversized DOT, or failed TLC orchestration. */
export class RichVerificationError extends Data.TaggedError("EffectMachineTlaRichVerificationError")<{
  readonly reason: "configuration" | "dot-limit" | "equivalence-run" | "io"
  readonly message: string
  readonly cause: unknown
}> {}

/** Typed operational failure channel for rich verification. */
export type RichVerificationFailure =
  | PortableValueError
  | GraphValidationError
  | RichModelError
  | RichExplorationError
  | RichVerificationError
  | TlcDotError
  | TlcRunError

const output = (run: TlcRunResult): string =>
  [run.stdout.trim(), run.stderr.trim()].filter((value) => value.length > 0).join("\n")

const evidence = (run: TlcRunResult): RichTlcEvidence => {
  const value = output(run)
  return {
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    outputSha256: hash(value),
    outputExcerpt: value.length <= 20_000 ? value : `[first output omitted]\n${value.slice(-20_000)}`
  }
}

const io = <A>(operation: () => Promise<A>): Effect.Effect<A, RichVerificationError> =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => new RichVerificationError({ reason: "io", message: String(cause), cause })
  })

const optionsError = (options: RichVerificationOptions): RichVerificationError | undefined => {
  const missing = options.jar.trim().length === 0
    ? "jar"
    : options.plannerVersion.trim().length === 0
    ? "plannerVersion"
    : options.tlcVersion.trim().length === 0
    ? "tlcVersion"
    : undefined
  if (missing !== undefined) {
    return new RichVerificationError({
      reason: "configuration",
      message: `${missing} must be non-empty`,
      cause: undefined
    })
  }
  if (options.maxDotBytes !== undefined && (!Number.isSafeInteger(options.maxDotBytes) || options.maxDotBytes < 1)) {
    return new RichVerificationError({
      reason: "configuration",
      message: "maxDotBytes must be a positive safe integer",
      cause: options.maxDotBytes
    })
  }
  return undefined
}

const tlcOptions = (
  options: RichVerificationOptions,
  cwd: string,
  arguments_: ReadonlyArray<string>
): TlcRunOptions => ({
  jar: options.jar,
  arguments: arguments_,
  cwd,
  ...(options.java === undefined ? {} : { java: options.java }),
  ...(options.environment === undefined ? {} : { environment: options.environment }),
  ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
  ...(options.maxHeap === undefined ? {} : { maxHeap: options.maxHeap })
})

const explorationEvidence = (
  result: RichExplorationResult
): Omit<RichExplorationResult, "graph" | "startup"> => ({
  completeness: result.completeness,
  states: result.states,
  transitions: result.transitions,
  maxDepth: result.maxDepth
})

interface CertificateInput {
  readonly model: MachineTest.FiniteModel
  readonly options: RichVerificationOptions
  readonly checkedAt: Date
  readonly invariants: ReadonlyArray<RichInvariant>
  readonly outcomes: ReadonlyArray<RichExternalOutcome>
  readonly reference: RichExplorationResult
  readonly planner: RichExplorationResult
  readonly plannerReference: GraphComparison
  readonly startupEquivalent: boolean
  readonly proof: TlcRunResult | undefined
  readonly referenceTlc: GraphComparison | undefined
  readonly equivalence: TlcRunResult | undefined
}

const certificate = (input: CertificateInput): RichVerificationCertificate => {
  const truncated = input.reference.completeness._tag === "Truncated" || input.planner.completeness._tag === "Truncated"
  const proofFailed = input.proof !== undefined && input.proof.exitCode !== 0
  const status: RichVerificationCertificate["status"] = truncated
    ? "truncated"
    : proofFailed
    ? "proof-failed"
    : !input.startupEquivalent || !input.plannerReference.equivalent
    ? "planner-mismatch"
    : input.referenceTlc?.equivalent !== true
    ? "tlc-mismatch"
    : "equivalent"
  const outcomes = input.outcomes.slice().sort((left, right) =>
    left.event.localeCompare(right.event) ||
    left.source._tag.localeCompare(right.source._tag) ||
    left.source.id.localeCompare(right.source.id) ||
    left.source.result.localeCompare(right.source.result)
  )
  const base = {
    certificateVersion: 1 as const,
    mode: "finite-rich-statechart-triple-check" as const,
    checkedAt: input.checkedAt.toISOString(),
    status,
    claim: "explicit-reference-relation-checked-by-tlc" as const,
    machineSha256: hash(unsafeCanonicalize(input.model)),
    domainSha256: hash(richModelMaterial(input.model, input.invariants, input.outcomes)),
    backends: {
      planner: { name: "@typeonce/effect-machine" as const, version: input.options.plannerVersion },
      reference: { name: "MachineTest.interpretModel" as const, version: input.options.plannerVersion },
      tlc: { name: "TLC" as const, version: input.options.tlcVersion }
    },
    semantics: [
      "compound",
      "parallel",
      "history",
      "choice",
      "always",
      "completion",
      "raised-events",
      "commands",
      "emissions",
      "external-outcomes",
      "bounded-children"
    ] as const,
    environment: {
      sha256: hash(unsafeCanonicalize(outcomes)),
      manifest: outcomes,
      outcomes: outcomes.length,
      effects: outcomes.filter(({ source }) => source._tag === "Effect").length,
      timers: outcomes.filter(({ source }) => source._tag === "Timer").length,
      children: outcomes.filter(({ source }) => source._tag === "Child").length
    },
    exploration: {
      reference: explorationEvidence(input.reference),
      planner: explorationEvidence(input.planner)
    },
    startup: {
      equivalent: input.startupEquivalent,
      referenceSha256: hash(unsafeCanonicalize(input.reference.startup)),
      plannerSha256: hash(unsafeCanonicalize(input.planner.startup))
    },
    plannerReference: input.plannerReference,
    proof: input.proof === undefined
      ? null
      : {
        passed: input.proof.exitCode === 0,
        invariants: ["NodeType", ...input.invariants.map(({ name }) => name)],
        evidence: evidence(input.proof)
      },
    referenceTlc: input.referenceTlc === undefined || input.equivalence === undefined
      ? null
      : { ...input.referenceTlc, evidence: evidence(input.equivalence) }
  }
  return { ...base, certificateSha256: hash(unsafeCanonicalize(base)) }
}

const runInDirectory = (
  model: MachineTest.FiniteModel,
  options: RichVerificationOptions,
  checkedAt: Date,
  directory: string
): Effect.Effect<RichVerificationResult, RichVerificationFailure> =>
  Effect.gen(function*() {
    const configured = yield* Effect.try({
      try: () => {
        const invariants = options.invariants ?? []
        const outcomes = options.externalOutcomes ?? []
        const budgets = resolveRichBudgets(options.budgets)
        validateRichInvariants(invariants)
        validateRichExternalOutcomes(model, outcomes)
        richModelMaterial(model, invariants, outcomes)
        return { invariants, outcomes, budgets }
      },
      catch: (cause) =>
        cause instanceof RichModelError || cause instanceof PortableValueError
          ? cause
          : new RichVerificationError({ reason: "configuration", message: String(cause), cause })
    })
    const { budgets, invariants, outcomes } = configured
    const planner = yield* exploreRichPlanner(model, budgets)
    const reference = yield* exploreRichReference(model, budgets)
    const plannerReference = compareGraphs(reference.graph, planner.graph)
    const startupEquivalent = stringify(unsafeCanonicalize(reference.startup)) ===
      stringify(unsafeCanonicalize(planner.startup))

    if (reference.completeness._tag === "Truncated" || planner.completeness._tag === "Truncated") {
      return {
        certificate: certificate({
          model,
          options,
          checkedAt,
          invariants,
          outcomes,
          reference,
          planner,
          plannerReference,
          startupEquivalent,
          proof: undefined,
          referenceTlc: undefined,
          equivalence: undefined
        }),
        reference,
        planner,
        tlcGraph: undefined,
        artifactDirectory: options.keepArtifacts === true ? directory : undefined
      }
    }

    const generated = generateRichTla(reference.graph, invariants)
    const modulePath = join(directory, `${generated.moduleName}.tla`)
    const proofConfigPath = join(directory, `${generated.moduleName}.cfg`)
    const equivalenceConfigPath = join(directory, `${generated.moduleName}.equivalence.cfg`)
    yield* io(() =>
      Promise.all([
        writeFile(modulePath, generated.module, "utf8"),
        writeFile(proofConfigPath, generated.proofConfig, "utf8"),
        writeFile(equivalenceConfigPath, generated.equivalenceConfig, "utf8")
      ]).then(() => undefined)
    )

    const proof = yield* runTlc(tlcOptions(options, directory, [
      "-workers",
      "1",
      "-metadir",
      join(directory, ".tlc-proof"),
      "-config",
      basename(proofConfigPath),
      basename(modulePath)
    ]))
    if (proof.exitCode !== 0) {
      return {
        certificate: certificate({
          model,
          options,
          checkedAt,
          invariants,
          outcomes,
          reference,
          planner,
          plannerReference,
          startupEquivalent,
          proof,
          referenceTlc: undefined,
          equivalence: undefined
        }),
        reference,
        planner,
        tlcGraph: undefined,
        artifactDirectory: options.keepArtifacts === true ? directory : undefined
      }
    }

    const graphStem = resolve(directory, generated.moduleName)
    const equivalence = yield* runTlc(tlcOptions(options, directory, [
      "-workers",
      "1",
      "-metadir",
      join(directory, ".tlc-equivalence"),
      "-dump",
      "dot,actionlabels",
      graphStem,
      "-config",
      basename(equivalenceConfigPath),
      basename(modulePath)
    ]))
    if (equivalence.exitCode !== 0) {
      return yield* new RichVerificationError({
        reason: "equivalence-run",
        message: `TLC equivalence run exited with ${equivalence.exitCode}`,
        cause: evidence(equivalence)
      })
    }

    const dotPath = `${graphStem}.dot`
    const dotStat = yield* io(() => stat(dotPath))
    const maxDotBytes = options.maxDotBytes ?? 50 * 1024 * 1024
    if (dotStat.size > maxDotBytes) {
      return yield* new RichVerificationError({
        reason: "dot-limit",
        message: `TLC DOT output exceeded ${maxDotBytes} bytes`,
        cause: { path: dotPath, bytes: dotStat.size }
      })
    }
    const dot = yield* io(() => readFile(dotPath, "utf8"))
    const tlcGraph = yield* parseTlcDot(dot, {
      variables: generated.variables,
      actionLabels: generated.actionLabels,
      state: generated.decodeState,
      edge: generated.decodeEdge
    })
    const referenceTlc = compareGraphs(reference.graph, tlcGraph)
    return {
      certificate: certificate({
        model,
        options,
        checkedAt,
        invariants,
        outcomes,
        reference,
        planner,
        plannerReference,
        startupEquivalent,
        proof,
        referenceTlc,
        equivalence
      }),
      reference,
      planner,
      tlcGraph,
      artifactDirectory: options.keepArtifacts === true ? directory : undefined
    }
  })

/**
 * Compares the real planner with the independent finite interpreter, then asks
 * TLC to check and reproduce the complete explicit reference relation.
 *
 * The certificate deliberately does not claim that TLC independently compiles
 * rich statechart semantics; that stronger claim belongs to the restricted
 * declarative compiler exposed by `verifyStrongModel`.
 */
export const verifyRichModel = (
  model: MachineTest.FiniteModel,
  options: RichVerificationOptions
): Effect.Effect<RichVerificationResult, RichVerificationFailure> =>
  Effect.gen(function*() {
    const invalid = optionsError(options)
    if (invalid !== undefined) return yield* invalid
    const checkedAt = yield* Effect.try({
      try: () => {
        const value = options.now?.() ?? new Date()
        if (!Number.isFinite(value.getTime())) throw new Error("now returned an invalid date")
        return value
      },
      catch: (cause) => new RichVerificationError({ reason: "configuration", message: String(cause), cause })
    })
    const directory = yield* io(() => mkdtemp(join(options.workRoot ?? tmpdir(), "effect-machine-rich-tla-")))
    const verification = runInDirectory(model, options, checkedAt, directory)
    return yield* options.keepArtifacts === true
      ? verification
      : Effect.ensuring(verification, Effect.promise(() => rm(directory, { recursive: true, force: true })))
  })
