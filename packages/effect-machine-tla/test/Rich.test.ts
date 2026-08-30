import { MachineTest } from "@typeonce/effect-machine/testing"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  compareGraphs,
  exploreRichPlanner,
  exploreRichReference,
  makeGraph,
  resolveRichBudgets,
  RichExpr,
  verifyRichModel
} from "../src/index.js"

const raisedModel: MachineTest.FiniteModel = {
  roots: [
    { _tag: "Atomic", key: "idle", value: 0 },
    {
      _tag: "Compound",
      key: "process",
      value: 1,
      initial: "working",
      states: [
        { _tag: "Atomic", key: "working", value: 2 },
        { _tag: "Atomic", key: "waiting", value: 3 }
      ]
    }
  ],
  initial: "idle",
  events: ["Begin"],
  internalEvents: ["Finish"],
  transitions: [
    {
      source: "idle",
      trigger: { type: "event", event: "Begin" },
      target: "process",
      reenter: false,
      raises: ["Finish"]
    },
    { source: "process.working", trigger: { type: "always" }, target: "process.waiting" },
    {
      source: "process.waiting",
      trigger: { type: "event", event: "Finish" },
      target: "idle",
      reenter: false
    }
  ]
}

const parallelChoiceModel: MachineTest.FiniteModel = {
  roots: [{
    _tag: "Parallel",
    key: "workflow",
    value: 0,
    output: "workflow:done",
    states: [
      {
        _tag: "Compound",
        key: "left",
        value: 1,
        initial: "idle",
        states: [
          { _tag: "Atomic", key: "idle", value: 2 },
          { _tag: "Final", key: "done", value: 3, output: "left:done" }
        ]
      },
      {
        _tag: "Compound",
        key: "right",
        value: 4,
        initial: "cold",
        states: [
          { _tag: "Atomic", key: "cold", value: 5 },
          { _tag: "Atomic", key: "warm", value: 6 },
          { _tag: "Final", key: "done", value: 7, output: "right:done" }
        ]
      }
    ]
  }],
  initial: "workflow",
  events: ["FinishLeft", "FinishRight"],
  transitions: [
    { source: "workflow.right.cold", trigger: { type: "always" }, target: "workflow.right.warm" },
    {
      source: "workflow.left.idle",
      trigger: { type: "event", event: "FinishLeft" },
      target: "workflow.left.done",
      reenter: false
    },
    {
      source: "workflow.right.warm",
      trigger: { type: "event", event: "FinishRight" },
      target: "workflow.right.done",
      reenter: false
    }
  ]
}

const choiceModel: MachineTest.FiniteModel = {
  roots: [{
    _tag: "Compound",
    key: "flow",
    value: 0,
    initial: "route",
    states: [
      {
        _tag: "Choice",
        key: "route",
        targets: ["flow.idle"],
        selected: "flow.idle"
      },
      { _tag: "Atomic", key: "idle", value: 1 },
      { _tag: "Final", key: "done", value: 2, output: "done" }
    ]
  }],
  initial: "flow",
  events: ["Finish"],
  transitions: [{
    source: "flow.idle",
    trigger: { type: "event", event: "Finish" },
    target: "flow.done",
    reenter: false
  }]
}

const historyModel: MachineTest.FiniteModel = {
  roots: [
    {
      _tag: "Compound",
      key: "workspace",
      value: 0,
      initial: "editor",
      states: [
        {
          _tag: "Compound",
          key: "editor",
          value: 1,
          initial: "writing",
          states: [
            { _tag: "Atomic", key: "writing", value: 2 },
            { _tag: "Atomic", key: "preview", value: 3 }
          ]
        },
        {
          _tag: "History",
          key: "exact",
          history: "deep",
          fallback: "workspace.editor.writing"
        }
      ]
    },
    { _tag: "Atomic", key: "outside", value: 4 }
  ],
  initial: "workspace",
  events: ["Advance", "Leave", "Resume"],
  transitions: [
    {
      source: "workspace.editor.writing",
      trigger: { type: "event", event: "Advance" },
      target: "workspace.editor.preview",
      reenter: false
    },
    {
      source: "workspace",
      trigger: { type: "event", event: "Leave" },
      target: "outside",
      reenter: false
    },
    {
      source: "outside",
      trigger: { type: "event", event: "Resume" },
      target: "workspace.exact",
      reenter: false
    }
  ]
}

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
  invariants: [{ name: "stable state is idle", predicate: RichExpr.active("idle") }],
  now: () => new Date("2026-08-30T00:00:00.000Z")
})

describe("rich finite statechart verification", () => {
  it("compares internal microsteps even when source and target states match", async () => {
    const budgets = resolveRichBudgets({ maxStates: 10, maxTransitions: 10 })
    const reference = await Effect.runPromise(exploreRichReference(raisedModel, budgets))
    const planner = await Effect.runPromise(exploreRichPlanner(raisedModel, budgets))
    expect(compareGraphs(reference.graph, planner.graph).equivalent).toBe(true)
    expect(reference.graph.states).toHaveLength(1)
    expect(reference.graph.edges).toHaveLength(1)
    expect(reference.graph.edges[0]?.observation).toMatchObject({
      microsteps: [{ event: "Begin", raisedEvents: ["Finish"] }, { event: "Begin" }, { event: "Finish" }]
    })
  })

  it.each(
    [
      ["parallel completion", parallelChoiceModel],
      ["initial choice", choiceModel],
      ["deep history", historyModel]
    ] as const
  )("matches planner and reference graphs for %s semantics", async (_name, model) => {
    const budgets = resolveRichBudgets({ maxStates: 100, maxTransitions: 1_000 })
    const reference = await Effect.runPromise(exploreRichReference(model, budgets))
    const planner = await Effect.runPromise(exploreRichPlanner(model, budgets))
    expect(reference.completeness).toEqual({ _tag: "Complete" })
    expect(planner.completeness).toEqual({ _tag: "Complete" })
    expect(compareGraphs(reference.graph, planner.graph).equivalent).toBe(true)
  })

  it("restores a deep history configuration and value register", () => {
    const trace = MachineTest.interpretModel(historyModel, ["Advance", "Leave", "Resume"])
    expect(trace.final.activePaths).toContain("workspace.editor.preview")
    expect(trace.final.history["workspace.exact"]?.active).toContain("workspace.editor.preview")
  })

  realTlc("checks the explicit rich relation and reproduces its observed graph", async () => {
    const result = await Effect.runPromise(verifyRichModel(raisedModel, options()))
    expect(result.certificate).toMatchObject({
      mode: "finite-rich-statechart-triple-check",
      status: "equivalent",
      claim: "explicit-reference-relation-checked-by-tlc",
      startup: { equivalent: true },
      plannerReference: { equivalent: true },
      proof: { passed: true },
      referenceTlc: { equivalent: true }
    })
  }, 60_000)

  realTlc("checks parallel, always, and completion semantics", async () => {
    const result = await Effect.runPromise(verifyRichModel(parallelChoiceModel, {
      ...options(),
      invariants: [{
        name: "automatic cold state settles",
        predicate: RichExpr.not(RichExpr.active("workflow.right.cold"))
      }]
    }))
    expect(result.certificate.status).toBe("equivalent")
    expect(result.certificate.startup.equivalent).toBe(true)
    expect(result.reference.graph.states).toHaveLength(4)
  }, 60_000)

  realTlc("checks transient initial-choice semantics", async () => {
    const result = await Effect.runPromise(verifyRichModel(choiceModel, {
      ...options(),
      invariants: [{ name: "choice pseudo-state is transient", predicate: RichExpr.not(RichExpr.active("flow.route")) }]
    }))
    expect(result.certificate.status).toBe("equivalent")
    expect(result.certificate.startup.equivalent).toBe(true)
  }, 60_000)

  realTlc("checks deep-history capture and restoration", async () => {
    const result = await Effect.runPromise(verifyRichModel(historyModel, {
      ...options(),
      invariants: [{
        name: "history pseudo-state is transient",
        predicate: RichExpr.not(RichExpr.active("workspace.exact"))
      }]
    }))
    expect(result.certificate.status).toBe("equivalent")
    expect(result.certificate.referenceTlc?.equivalent).toBe(true)
  }, 60_000)

  realTlc("returns a proof-failure certificate for a violated serialized invariant", async () => {
    const result = await Effect.runPromise(verifyRichModel(raisedModel, {
      ...options(),
      invariants: [{ name: "process remains active", predicate: RichExpr.active("process") }]
    }))
    expect(result.certificate.status).toBe("proof-failed")
    expect(result.certificate.proof?.passed).toBe(false)
    expect(result.certificate.referenceTlc).toBeNull()
  }, 60_000)

  it("never runs TLC or reports equivalence after exploration truncates", async () => {
    const result = await Effect.runPromise(verifyRichModel(raisedModel, {
      ...options(),
      budgets: { maxDepth: 0, maxStates: 10, maxTransitions: 10 }
    }))
    expect(result.certificate.status).toBe("truncated")
    expect(result.certificate.proof).toBeNull()
    expect(result.tlcGraph).toBeUndefined()
  })

  it("detects microstep observation sabotage even when states and events match", async () => {
    const budgets = resolveRichBudgets({ maxStates: 10, maxTransitions: 10 })
    const reference = await Effect.runPromise(exploreRichReference(raisedModel, budgets))
    const state = new Map(reference.graph.states.map((item) => [item.id, item.value]))
    const sabotaged = await Effect.runPromise(makeGraph({
      initial: reference.graph.initial.map((id) => state.get(id)),
      states: [...state.values()],
      edges: reference.graph.edges.map((edge, index) => ({
        source: state.get(edge.source),
        target: state.get(edge.target),
        action: edge.action,
        observation: index === 0 ? { changed: "sabotaged" } : edge.observation
      }))
    }))
    const comparison = compareGraphs(reference.graph, sabotaged)
    expect(comparison.equivalent).toBe(false)
    expect(comparison.difference.missingEdges).toHaveLength(1)
    expect(comparison.difference.unexpectedEdges).toHaveLength(1)
  })
})
