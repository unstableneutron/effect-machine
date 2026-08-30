/**
 * Versioned bounded-verification certificates.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { hash, PortableValueError, unsafeCanonicalize } from "./Canonical.js"
import type { CanonicalGraph } from "./Graph.js"

/**
 * One implementation participating in a verification result.
 *
 * @category models
 * @since 0.31.0
 */
export interface BackendIdentity {
  readonly name: string
  readonly version: string
}

/**
 * The only two honest outcomes of bounded exploration.
 *
 * @category models
 * @since 0.31.0
 */
export type BoundedCompleteness =
  | { readonly _tag: "Complete" }
  | {
    readonly _tag: "Truncated"
    readonly reasons: ReadonlyArray<"depth" | "states" | "transitions">
  }

/**
 * A certificate for one planner-derived bounded graph.
 *
 * This certificate does not claim an independent TLA/runtime translation.
 *
 * @category models
 * @since 0.31.0
 */
export interface BoundedExplorationCertificate {
  readonly certificateVersion: 1
  readonly mode: "bounded-observational"
  readonly claim: "planner graph explored relative to the supplied finite events and state equivalence"
  readonly checkedAt: string
  readonly backend: BackendIdentity
  readonly machineSha256: string
  readonly domainSha256: string
  readonly graphSha256: string
  readonly certificateSha256: string
  readonly completeness: BoundedCompleteness
  readonly states: number
  readonly edges: number
  readonly maxDepth: number
  readonly plannedTransitions: number
  readonly invariants: ReadonlyArray<string>
}

/**
 * Raised when certificate metadata would make a result ambiguous or
 * non-reproducible.
 *
 * @category errors
 * @since 0.31.0
 */
export class CertificateError extends Data.TaggedError("EffectMachineTlaCertificateError")<{
  readonly field: "backend.name" | "backend.version" | "checkedAt" | "invariant"
  readonly message: string
}> {}

/**
 * Evidence required to build an observational certificate.
 *
 * @category models
 * @since 0.31.0
 */
export interface BoundedCertificateInput {
  readonly backend: BackendIdentity
  readonly machine: unknown
  readonly domain: unknown
  readonly graph: CanonicalGraph
  readonly completeness: BoundedCompleteness
  readonly maxDepth: number
  readonly plannedTransitions: number
  readonly invariants?: ReadonlyArray<string>
  readonly now?: () => Date
}

const unsafeBuildCertificate = (input: BoundedCertificateInput): BoundedExplorationCertificate => {
  if (input.backend.name.trim().length === 0) {
    throw new CertificateError({ field: "backend.name", message: "Backend name must be non-empty" })
  }
  if (input.backend.version.trim().length === 0) {
    throw new CertificateError({ field: "backend.version", message: "Backend version must be non-empty" })
  }
  const invariants = [...(input.invariants ?? [])]
  for (const invariant of invariants) {
    if (invariant.trim().length === 0) {
      throw new CertificateError({ field: "invariant", message: "Invariant names must be non-empty" })
    }
  }
  invariants.sort()
  const now = input.now?.() ?? new Date()
  if (!Number.isFinite(now.getTime())) {
    throw new CertificateError({ field: "checkedAt", message: "Certificate time must be a valid date" })
  }
  const base = {
    certificateVersion: 1 as const,
    mode: "bounded-observational" as const,
    claim: "planner graph explored relative to the supplied finite events and state equivalence" as const,
    checkedAt: now.toISOString(),
    backend: input.backend,
    machineSha256: hash(unsafeCanonicalize(input.machine)),
    domainSha256: hash(unsafeCanonicalize(input.domain)),
    graphSha256: input.graph.hash,
    completeness: input.completeness,
    states: input.graph.states.length,
    edges: input.graph.edges.length,
    maxDepth: input.maxDepth,
    plannedTransitions: input.plannedTransitions,
    invariants
  }
  return {
    ...base,
    certificateSha256: hash(unsafeCanonicalize(base))
  }
}

/**
 * Builds a versioned observational certificate from a canonical graph.
 *
 * @category constructors
 * @since 0.31.0
 */
export const buildBoundedCertificate = (
  input: BoundedCertificateInput
): Effect.Effect<BoundedExplorationCertificate, CertificateError | PortableValueError> =>
  Effect.try({
    try: () => unsafeBuildCertificate(input),
    catch: (cause) =>
      cause instanceof CertificateError || cause instanceof PortableValueError
        ? cause
        : new CertificateError({ field: "checkedAt", message: String(cause) })
  })
