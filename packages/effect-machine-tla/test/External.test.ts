import { MachineTest } from "@typeonce/effect-machine/testing"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  compareGraphs,
  exploreRichPlanner,
  exploreRichReference,
  hash,
  makeGraph,
  resolveRichBudgets,
  RichExpr,
  type RichExternalOutcome,
  richModelMaterial,
  validateRichExternalOutcomes,
  verifyRichModel
} from "../src/index.js"

const observedModel: MachineTest.FiniteModel = {
  roots: [
    { _tag: "Atomic", key: "idle", value: 0 },
    { _tag: "Atomic", key: "active", value: 1 }
  ],
  initial: "idle",
  events: ["Dispatch"],
  internalEvents: ["Acknowledge"],
  emittedEvents: ["Published"],
  children: ["worker-0", "worker-1"],
  transitions: [
    {
      source: "idle",
      trigger: { type: "event", event: "Dispatch" },
      target: "active",
      reenter: false,
      raises: ["Acknowledge"],
      emits: ["Published"],
      commands: [
        { _tag: "SendTo", child: "worker-0", event: "Work" },
        { _tag: "Stop", child: "worker-1" }
      ]
    },
    {
      source: "active",
      trigger: { type: "event", event: "Acknowledge" },
      target: "idle",
      reenter: false
    }
  ]
}

const startupModel: MachineTest.FiniteModel = {
  roots: [
    { _tag: "Atomic", key: "idle", value: 0 },
    { _tag: "Atomic", key: "ready", value: 1 }
  ],
  initial: "idle",
  events: ["Reset"],
  emittedEvents: ["Started"],
  children: ["worker-0"],
  transitions: [{
    source: "idle",
    trigger: { type: "always" },
    target: "ready",
    emits: ["Started"],
    commands: [{ _tag: "SendTo", child: "worker-0", event: "Initialize" }]
  }]
}

const outcomeModel: MachineTest.FiniteModel = {
  roots: [
    { _tag: "Atomic", key: "loading", value: 0 },
    { _tag: "Atomic", key: "ready", value: 1 },
    { _tag: "Atomic", key: "failed", value: 2 }
  ],
  initial: "loading",
  events: [
    "EffectSucceeded",
    "EffectFailed",
    "TimerFired",
    "TimerCancelled",
    "ChildDone",
    "ChildFailed",
    "ChildStopped",
    "Reset"
  ],
  children: ["worker-0"],
  transitions: [
    {
      source: "loading",
      trigger: { type: "event", event: "EffectSucceeded" },
      target: "ready",
      reenter: false
    },
    {
      source: "loading",
      trigger: { type: "event", event: "EffectFailed" },
      target: "failed",
      reenter: false
    },
    {
      source: "loading",
      trigger: { type: "event", event: "TimerFired" },
      target: "failed",
      reenter: false
    },
    {
      source: "loading",
      trigger: { type: "event", event: "TimerCancelled" },
      target: "failed",
      reenter: false
    },
    {
      source: "loading",
      trigger: { type: "event", event: "ChildDone" },
      target: "ready",
      reenter: false
    },
    {
      source: "loading",
      trigger: { type: "event", event: "ChildFailed" },
      target: "failed",
      reenter: false
    },
    {
      source: "loading",
      trigger: { type: "event", event: "ChildStopped" },
      target: "failed",
      reenter: false
    },
    {
      source: "ready",
      trigger: { type: "event", event: "Reset" },
      target: "loading",
      reenter: false
    },
    {
      source: "failed",
      trigger: { type: "event", event: "Reset" },
      target: "loading",
      reenter: false
    }
  ]
}

const outcomes: ReadonlyArray<RichExternalOutcome> = [
  { event: "TimerCancelled", source: { _tag: "Timer", id: "deadline", result: "cancelled" } },
  { event: "ChildStopped", source: { _tag: "Child", id: "worker-0", result: "stopped" } },
  { event: "EffectSucceeded", source: { _tag: "Effect", id: "load", result: "success" } },
  { event: "ChildDone", source: { _tag: "Child", id: "worker-0", result: "done" } },
  { event: "TimerFired", source: { _tag: "Timer", id: "deadline", result: "fired" } },
  { event: "EffectFailed", source: { _tag: "Effect", id: "load", result: "network" } },
  { event: "ChildFailed", source: { _tag: "Child", id: "worker-0", result: "failed" } }
]

const jar = process.env.TLA2TOOLS_JAR
const java = process.env.TLA_JAVA
const realTlc = jar === undefined ? it.skip : it

const options = () => ({
  jar: jar ?? "unused-tla2tools.jar",
  ...(java === undefined ? {} : { java }),
  ...(process.env.LD_LIBRARY_PATH === undefined
    ? {}
    : { environment: { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } }),
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0",
  timeoutMs: 60_000,
  now: () => new Date("2026-08-30T00:00:00.000Z")
})

describe("rich observable work and finite external outcomes", () => {
  it("compares commands and emissions even when a macrostep returns to the same state", async () => {
    const budgets = resolveRichBudgets({ maxStates: 10, maxTransitions: 10 })
    const reference = await Effect.runPromise(exploreRichReference(observedModel, budgets))
    const planner = await Effect.runPromise(exploreRichPlanner(observedModel, budgets))

    expect(compareGraphs(reference.graph, planner.graph).equivalent).toBe(true)
    expect(reference.graph.states).toHaveLength(1)
    expect(reference.graph.edges[0]?.observation).toMatchObject({
      commands: [
        { _tag: "SendTo", child: "worker-0", event: "Work" },
        { _tag: "Stop", child: "worker-1" }
      ],
      emittedEvents: ["Published"],
      microsteps: [
        {
          event: "Dispatch",
          commands: [
            { _tag: "SendTo", child: "worker-0", event: "Work" },
            { _tag: "Stop", child: "worker-1" }
          ],
          emittedEvents: ["Published"]
        },
        { event: "Acknowledge", commands: [], emittedEvents: [] }
      ]
    })
  })

  it("compares startup commands and emissions separately from the steady-state graph", async () => {
    const budgets = resolveRichBudgets({ maxStates: 10, maxTransitions: 10 })
    const reference = await Effect.runPromise(exploreRichReference(startupModel, budgets))
    const planner = await Effect.runPromise(exploreRichPlanner(startupModel, budgets))

    expect(reference.startup).toEqual(planner.startup)
    expect(reference.startup).toMatchObject({
      commands: [{ _tag: "SendTo", child: "worker-0", event: "Initialize" }],
      emittedEvents: ["Started"]
    })
    expect(compareGraphs(reference.graph, planner.graph).equivalent).toBe(true)
  })

  it("detects command or emission sabotage when the state relation is unchanged", async () => {
    const budgets = resolveRichBudgets({ maxStates: 10, maxTransitions: 10 })
    const reference = await Effect.runPromise(exploreRichReference(observedModel, budgets))
    const states = new Map(reference.graph.states.map(({ id, value }) => [id, value]))
    const sabotaged = await Effect.runPromise(makeGraph({
      initial: reference.graph.initial.map((id) => states.get(id)),
      states: [...states.values()],
      edges: reference.graph.edges.map((edge) => ({
        source: states.get(edge.source),
        target: states.get(edge.target),
        action: edge.action,
        observation: {
          ...(edge.observation as Readonly<Record<string, unknown>>),
          commands: [],
          emittedEvents: []
        }
      }))
    }))

    const comparison = compareGraphs(reference.graph, sabotaged)
    expect(comparison.equivalent).toBe(false)
    expect(comparison.difference.missingEdges).toHaveLength(1)
    expect(comparison.difference.unexpectedEdges).toHaveLength(1)
  })

  realTlc("reproduces command and emission observations in the TLC graph", async () => {
    const result = await Effect.runPromise(verifyRichModel(observedModel, {
      ...options(),
      invariants: [{ name: "raised acknowledgement settles", predicate: RichExpr.active("idle") }]
    }))

    expect(result.certificate.status).toBe("equivalent")
    expect(result.certificate.plannerReference.equivalent).toBe(true)
    expect(result.certificate.referenceTlc?.equivalent).toBe(true)
    expect(result.certificate.semantics).toContain("commands")
    expect(result.certificate.semantics).toContain("emissions")
  }, 60_000)

  realTlc("checks every finite Effect, timer, and bounded-child outcome", async () => {
    const result = await Effect.runPromise(verifyRichModel(outcomeModel, {
      ...options(),
      externalOutcomes: outcomes,
      invariants: [{
        name: "finite outcome states",
        predicate: RichExpr.or(
          RichExpr.active("loading"),
          RichExpr.or(RichExpr.active("ready"), RichExpr.active("failed"))
        )
      }]
    }))

    expect(result.certificate.status).toBe("equivalent")
    expect(result.reference.graph.states).toHaveLength(3)
    expect(result.reference.graph.edges).toHaveLength(24)
    expect(result.certificate.environment).toMatchObject({
      outcomes: 7,
      effects: 2,
      timers: 2,
      children: 3
    })
    expect(result.certificate.environment.manifest.map(({ event }) => event)).toEqual(
      outcomes.map(({ event }) => event).sort()
    )
    expect(result.certificate.referenceTlc?.equivalent).toBe(true)
  }, 60_000)

  it("validates finite outcome manifests and hashes them independent of declaration order", () => {
    expect(() => validateRichExternalOutcomes(outcomeModel, outcomes)).not.toThrow()
    expect(hash(richModelMaterial(outcomeModel, [], outcomes))).toBe(
      hash(richModelMaterial(outcomeModel, [], outcomes.slice().reverse()))
    )
    expect(() =>
      validateRichExternalOutcomes(outcomeModel, [
        outcomes[0]!,
        { event: outcomes[0]!.event, source: { _tag: "Timer", id: "other", result: "fired" } }
      ])
    ).toThrow(/unique public events/)
    expect(() =>
      validateRichExternalOutcomes(outcomeModel, [
        outcomes[0]!,
        { event: "Reset", source: { _tag: "Timer", id: "deadline", result: "cancelled" } }
      ])
    ).toThrow(/source mappings must be unique/)
    expect(() =>
      validateRichExternalOutcomes(outcomeModel, [{
        event: "ChildDone",
        source: { _tag: "Child", id: "unbounded", result: "done" }
      }])
    ).toThrow(/undeclared bounded child/)
    expect(() =>
      validateRichExternalOutcomes(outcomeModel, [{
        event: "TimerFired",
        source: { _tag: "Timer", id: "deadline", result: "late" }
      }] as unknown as ReadonlyArray<RichExternalOutcome>)
    ).toThrow(/fired or cancelled/)
    expect(() =>
      validateRichExternalOutcomes(
        outcomeModel,
        Array.from({ length: 257 }, () => outcomes[0]!)
      )
    ).toThrow(/at most 256/)
  })
})
