/**
 * End-to-end strong finite verification orchestration.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { hash, type PortableValueError, unsafeCanonicalize } from "./Canonical.js"
import { parseTlcDot, type TlcDotError } from "./Dot.js"
import { type CanonicalGraph, compareGraphs, type GraphComparison, type GraphValidationError } from "./Graph.js"
import {
  type ResolvedStrongModel,
  resolveStrongModel,
  type StrongModel,
  type StrongModelBudgets,
  type StrongModelError
} from "./StrongModel.js"
import { exploreStrongPlanner, type StrongPlannerError } from "./StrongPlanner.js"
import { generateStrongTla, strongModelMaterial } from "./StrongTla.js"
import { runTlc, type TlcRunError, type TlcRunOptions, type TlcRunResult } from "./Tlc.js"

/**
 * Options for real TLC proof and graph-equivalence runs.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongVerificationOptions {
  readonly jar: string
  readonly plannerVersion: string
  readonly tlcVersion: string
  readonly java?: string
  readonly environment?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly maxDotBytes?: number
  readonly maxHeap?: string
  readonly budgets?: StrongModelBudgets
  readonly workRoot?: string
  readonly keepArtifacts?: boolean
  readonly now?: () => Date
}

/**
 * Bounded process evidence retained without embedding unbounded TLC output.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongTlcEvidence {
  readonly exitCode: number
  readonly durationMs: number
  readonly outputSha256: string
  readonly outputExcerpt: string
}

/**
 * Versioned certificate for proof plus exact dual-backend graph comparison.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongVerificationCertificate {
  readonly certificateVersion: 1
  readonly mode: "finite-tla-planner-equivalence"
  readonly checkedAt: string
  readonly status: "equivalent" | "graph-mismatch" | "proof-failed"
  readonly machine: string
  readonly machineSha256: string
  readonly domainSha256: string
  readonly certificateSha256: string
  readonly backends: {
    readonly planner: { readonly name: "@typeonce/effect-machine"; readonly version: string }
    readonly tlc: { readonly name: "TLC"; readonly version: string }
  }
  readonly estimates: ResolvedStrongModel["estimates"]
  readonly proof: {
    readonly passed: boolean
    readonly invariants: ReadonlyArray<string>
    readonly evidence: StrongTlcEvidence
  }
  readonly equivalence: null | {
    readonly attempted: true
    readonly equivalent: boolean
    readonly graphSha256: string
    readonly plannerStates: number
    readonly tlcStates: number
    readonly plannerEdges: number
    readonly tlcEdges: number
    readonly evidence: StrongTlcEvidence
  }
}

/**
 * Full retained result for one strong verification run.
 *
 * @category models
 * @since 0.31.0
 */
export interface StrongVerificationResult {
  readonly model: ResolvedStrongModel
  readonly certificate: StrongVerificationCertificate
  readonly comparison: GraphComparison | undefined
  readonly plannerGraph: CanonicalGraph | undefined
  readonly tlcGraph: CanonicalGraph | undefined
  readonly artifactDirectory: string | undefined
}

/**
 * Raised for artifact I/O, invalid backend metadata, oversized DOT output, or
 * an operationally failed equivalence pass.
 *
 * @category errors
 * @since 0.31.0
 */
export class StrongVerificationError extends Data.TaggedError("EffectMachineTlaStrongVerificationError")<{
  readonly reason: "configuration" | "dot-limit" | "equivalence-run" | "io"
  readonly message: string
  readonly cause: unknown
}> {}

/**
 * Typed failure channel for strong verification operations.
 *
 * @category errors
 * @since 0.31.0
 */
export type StrongVerificationFailure =
  | PortableValueError
  | GraphValidationError
  | StrongModelError
  | StrongPlannerError
  | StrongVerificationError
  | TlcDotError
  | TlcRunError

const processOutput = (run: TlcRunResult): string =>
  [run.stdout.trim(), run.stderr.trim()].filter((value) => value.length > 0).join("\n")

const processEvidence = (run: TlcRunResult): StrongTlcEvidence => {
  const output = processOutput(run)
  return {
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    outputSha256: hash(output),
    outputExcerpt: output.length <= 20_000 ? output : `[first output omitted]\n${output.slice(-20_000)}`
  }
}

const validateOptions = (options: StrongVerificationOptions): Effect.Effect<void, StrongVerificationError> => {
  const invalid = options.jar.trim().length === 0
    ? "jar"
    : options.plannerVersion.trim().length === 0
    ? "plannerVersion"
    : options.tlcVersion.trim().length === 0
    ? "tlcVersion"
    : undefined
  const invalidLimit = options.maxDotBytes !== undefined &&
      (!Number.isSafeInteger(options.maxDotBytes) || options.maxDotBytes < 1)
    ? "maxDotBytes"
    : undefined
  return invalid === undefined && invalidLimit === undefined
    ? Effect.void
    : Effect.fail(
      new StrongVerificationError({
        reason: "configuration",
        message: invalid === undefined
          ? `${invalidLimit} must be a positive safe integer`
          : `${invalid} must be non-empty`,
        cause: undefined
      })
    )
}

const resolveCheckedAt = (options: StrongVerificationOptions): Effect.Effect<Date, StrongVerificationError> =>
  Effect.try({
    try: () => {
      const checkedAt = options.now?.() ?? new Date()
      if (!Number.isFinite(checkedAt.getTime())) {
        throw new StrongVerificationError({
          reason: "configuration",
          message: "now returned an invalid date",
          cause: checkedAt
        })
      }
      return checkedAt
    },
    catch: (cause) =>
      cause instanceof StrongVerificationError
        ? cause
        : new StrongVerificationError({ reason: "configuration", message: String(cause), cause })
  })

const io = <A>(operation: () => Promise<A>): Effect.Effect<A, StrongVerificationError> =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => new StrongVerificationError({ reason: "io", message: String(cause), cause })
  })

const tlcOptions = (
  options: StrongVerificationOptions,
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

const domainMaterial = (model: ResolvedStrongModel) =>
  unsafeCanonicalize({
    controls: model.controls,
    variables: model.variables,
    inputs: model.inputs.map(({ action, payload }) => ({ action, payload }))
  })

const buildCertificate = (
  model: ResolvedStrongModel,
  options: StrongVerificationOptions,
  proof: TlcRunResult,
  comparison: GraphComparison | undefined,
  equivalence: TlcRunResult | undefined
): StrongVerificationCertificate => {
  const now = options.now?.() ?? new Date()
  const status: StrongVerificationCertificate["status"] = proof.exitCode !== 0
    ? "proof-failed"
    : comparison?.equivalent === true
    ? "equivalent"
    : "graph-mismatch"
  const base = {
    certificateVersion: 1 as const,
    mode: "finite-tla-planner-equivalence" as const,
    checkedAt: now.toISOString(),
    status,
    machine: model.name,
    machineSha256: hash(strongModelMaterial(model)),
    domainSha256: hash(domainMaterial(model)),
    backends: {
      planner: { name: "@typeonce/effect-machine" as const, version: options.plannerVersion },
      tlc: { name: "TLC" as const, version: options.tlcVersion }
    },
    estimates: model.estimates,
    proof: {
      passed: proof.exitCode === 0,
      invariants: ["TypeOK", ...model.invariants.map(({ name }) => name)],
      evidence: processEvidence(proof)
    },
    equivalence: comparison === undefined || equivalence === undefined
      ? null
      : {
        attempted: true as const,
        equivalent: comparison.equivalent,
        graphSha256: comparison.expectedHash,
        plannerStates: comparison.expectedStates,
        tlcStates: comparison.actualStates,
        plannerEdges: comparison.expectedEdges,
        tlcEdges: comparison.actualEdges,
        evidence: processEvidence(equivalence)
      }
  }
  return { ...base, certificateSha256: hash(unsafeCanonicalize(base)) }
}

const runInDirectory = (
  model: ResolvedStrongModel,
  options: StrongVerificationOptions,
  directory: string
): Effect.Effect<StrongVerificationResult, StrongVerificationFailure> =>
  Effect.gen(function*() {
    const generated = generateStrongTla(model)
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
        model,
        certificate: buildCertificate(model, options, proof, undefined, undefined),
        comparison: undefined,
        plannerGraph: undefined,
        tlcGraph: undefined,
        artifactDirectory: options.keepArtifacts === true ? directory : undefined
      }
    }

    const planner = yield* exploreStrongPlanner(model, options.plannerVersion)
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
      return yield* new StrongVerificationError({
        reason: "equivalence-run",
        message: `TLC equivalence run exited with ${equivalence.exitCode}`,
        cause: processEvidence(equivalence)
      })
    }

    const dotPath = `${graphStem}.dot`
    const dotStat = yield* io(() => stat(dotPath))
    const maxDotBytes = options.maxDotBytes ?? 50 * 1024 * 1024
    if (dotStat.size > maxDotBytes) {
      return yield* new StrongVerificationError({
        reason: "dot-limit",
        message: `TLC DOT output exceeded ${maxDotBytes} bytes`,
        cause: { path: dotPath, bytes: dotStat.size }
      })
    }
    const dot = yield* io(() => readFile(dotPath, "utf8"))
    const tlcGraph = yield* parseTlcDot(dot, {
      variables: generated.variables,
      actionLabels: generated.actionLabels,
      state: (assignments) => generated.decodeState(assignments)
    })
    const comparison = compareGraphs(planner.graph, tlcGraph)
    return {
      model,
      certificate: buildCertificate(model, options, proof, comparison, equivalence),
      comparison,
      plannerGraph: planner.graph,
      tlcGraph,
      artifactDirectory: options.keepArtifacts === true ? directory : undefined
    }
  })

/**
 * Runs TLC proof first, then compares a separately generated TLC graph with
 * exhaustive exploration through the real Effect Machine planner.
 *
 * Proof failures and graph mismatches are successful, inspectable
 * certificates. Operational failures remain in the typed Effect error
 * channel.
 *
 * @category verification
 * @since 0.31.0
 */
export const verifyStrongModel = (
  model: StrongModel,
  options: StrongVerificationOptions
): Effect.Effect<StrongVerificationResult, StrongVerificationFailure> =>
  Effect.gen(function*() {
    yield* validateOptions(options)
    const checkedAt = yield* resolveCheckedAt(options)
    const resolvedOptions = { ...options, now: () => checkedAt }
    const resolved = yield* resolveStrongModel(model, options.budgets)
    const directory = yield* io(() => mkdtemp(join(options.workRoot ?? tmpdir(), "effect-machine-tla-")))
    const verification = runInDirectory(resolved, resolvedOptions, directory)
    return yield* options.keepArtifacts === true
      ? verification
      : Effect.ensuring(verification, Effect.promise(() => rm(directory, { recursive: true, force: true })))
  })
