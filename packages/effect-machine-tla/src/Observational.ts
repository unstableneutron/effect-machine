/**
 * Observational certificates over Effect Machine's bounded planner explorer.
 *
 * @since 0.31.0
 */

import type * as EffectMachine from "@typeonce/effect-machine"
import { MachineTest } from "@typeonce/effect-machine/testing"
import type * as Effect from "effect/Effect"
import * as EffectRuntime from "effect/Effect"
import * as EffectGraph from "effect/Graph"
import { PortableValueError, stringify, unsafeCanonicalize } from "./Canonical.js"
import {
  type BackendIdentity,
  type BoundedExplorationCertificate,
  buildBoundedCertificate,
  type CertificateError
} from "./Certificate.js"
import { type CanonicalGraph, GraphValidationError, unsafeMakeGraph } from "./Graph.js"

type AnyMachine = EffectMachine.Machine.Machine.Any

/**
 * Evidence passed to an observational state projection.
 *
 * @category models
 * @since 0.31.0
 */
export interface ObservationalStateContext<
  M extends AnyMachine,
  Key extends MachineTest.ExplorationKey
> {
  readonly node: MachineTest.ExplorationNode<M, Key>
}

/**
 * Evidence passed to observational edge projections.
 *
 * @category models
 * @since 0.31.0
 */
export interface ObservationalEdgeContext<
  M extends AnyMachine,
  Key extends MachineTest.ExplorationKey
> {
  readonly source: MachineTest.ExplorationNode<M, Key>
  readonly target: MachineTest.ExplorationNode<M, Key>
  readonly edge: MachineTest.ExplorationEdge<M>
}

/**
 * Portable manifests and projections defining an observational claim.
 *
 * The domain manifest must describe the finite event representatives and the
 * state equivalence chosen by `MachineTest.explore`.
 *
 * @category models
 * @since 0.31.0
 */
export interface ObservationalOptions<
  M extends AnyMachine,
  Key extends MachineTest.ExplorationKey
> {
  readonly backend: BackendIdentity
  readonly machine: unknown
  readonly domain: unknown
  readonly state: (context: ObservationalStateContext<M, Key>) => unknown
  readonly action: (context: ObservationalEdgeContext<M, Key>) => unknown
  readonly observation?: (context: ObservationalEdgeContext<M, Key>) => unknown
  readonly invariants?: ReadonlyArray<string>
  readonly now?: () => Date
}

/**
 * A canonical graph plus its honest bounded-exploration certificate.
 *
 * @category models
 * @since 0.31.0
 */
export interface ObservationalResult {
  readonly graph: CanonicalGraph
  readonly certificate: BoundedExplorationCertificate
}

/**
 * Raised when a projection throws, merges concrete exploration nodes, or
 * encounters a malformed graph reference.
 *
 * @category errors
 * @since 0.31.0
 */
export class ObservationalProjectionError extends Error {
  readonly _tag = "EffectMachineTlaObservationalProjectionError"
  constructor(
    readonly reason: "collision" | "missing-node" | "projection-threw",
    message: string
  ) {
    super(message)
    this.name = this._tag
  }
}

const projectGraph = <M extends AnyMachine, Key extends MachineTest.ExplorationKey>(
  exploration: MachineTest.Exploration<M, Key>,
  options: ObservationalOptions<M, Key>
): EffectRuntime.Effect<
  CanonicalGraph,
  PortableValueError | GraphValidationError | ObservationalProjectionError
> =>
  EffectRuntime.try({
    try: () => {
      const snapshot = EffectGraph.toSnapshot(exploration.graph)
      const projectedByIndex = new Map<number, unknown>()
      const projectedIds = new Map<string, number>()
      const nodesByIndex = new Map(snapshot.nodes.map(({ data, index }) => [index, data]))

      for (const { data: node, index } of snapshot.nodes) {
        const projected = options.state({ node })
        const id = stringify(unsafeCanonicalize(projected))
        const previous = projectedIds.get(id)
        if (previous !== undefined && previous !== index) {
          throw new ObservationalProjectionError(
            "collision",
            `State projection merged exploration nodes ${previous} and ${index}; use a complete logical snapshot projection`
          )
        }
        projectedIds.set(id, index)
        projectedByIndex.set(index, projected)
      }

      const projected = (index: number): unknown => {
        if (!projectedByIndex.has(index)) {
          throw new ObservationalProjectionError("missing-node", `Exploration graph references missing node ${index}`)
        }
        return projectedByIndex.get(index)
      }
      const node = (index: number): MachineTest.ExplorationNode<M, Key> => {
        const value = nodesByIndex.get(index)
        if (value === undefined) {
          throw new ObservationalProjectionError("missing-node", `Exploration graph references missing node ${index}`)
        }
        return value
      }

      return unsafeMakeGraph({
        initial: [projected(exploration.start)],
        states: snapshot.nodes.map(({ index }) => projected(index)),
        edges: snapshot.edges.map(({ data: edge, source, target }) => {
          const context = { source: node(source), target: node(target), edge }
          return {
            source: projected(source),
            target: projected(target),
            action: options.action(context),
            ...(options.observation === undefined ? {} : { observation: options.observation(context) })
          }
        })
      })
    },
    catch: (cause) =>
      cause instanceof PortableValueError || cause instanceof GraphValidationError ||
        cause instanceof ObservationalProjectionError
        ? cause
        : new ObservationalProjectionError("projection-threw", String(cause))
  })

/**
 * Certifies an already completed `MachineTest.explore` result.
 *
 * @category verification
 * @since 0.31.0
 */
export const certifyExploration = <M extends AnyMachine, Key extends MachineTest.ExplorationKey>(
  exploration: MachineTest.Exploration<M, Key>,
  options: ObservationalOptions<M, Key>
): EffectRuntime.Effect<
  ObservationalResult,
  PortableValueError | GraphValidationError | ObservationalProjectionError | CertificateError
> =>
  EffectRuntime.gen(function*() {
    const graph = yield* projectGraph(exploration, options)
    const certificate = yield* buildBoundedCertificate({
      backend: options.backend,
      machine: options.machine,
      domain: options.domain,
      graph,
      completeness: exploration.completeness._tag === "Complete"
        ? { _tag: "Complete" }
        : { _tag: "Truncated", reasons: exploration.completeness.reasons },
      maxDepth: exploration.stats.maxDepth,
      plannedTransitions: exploration.stats.plannedTransitions,
      ...(options.invariants === undefined ? {} : { invariants: options.invariants }),
      ...(options.now === undefined ? {} : { now: options.now })
    })
    return { graph, certificate }
  })

/**
 * Runs a caller-supplied Effect Machine exploration and certifies its result
 * without erasing the exploration's error or service channels.
 *
 * @category verification
 * @since 0.31.0
 */
export const verifyExploration = <
  M extends AnyMachine,
  Key extends MachineTest.ExplorationKey,
  E,
  R
>(
  exploration: Effect.Effect<MachineTest.Exploration<M, Key>, E, R>,
  options: ObservationalOptions<M, Key>
): Effect.Effect<
  ObservationalResult,
  E | PortableValueError | GraphValidationError | ObservationalProjectionError | CertificateError,
  R
> => EffectRuntime.flatMap(exploration, (result) => certifyExploration(result, options))
