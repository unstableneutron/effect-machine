import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { MachineTest } from "../../src/testing/index.js"

const event = (_tag: string): { readonly _tag: string } => ({ _tag })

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

describe("MachineTest finite raised events", () => {
  it.effect("matches planner FIFO delivery after automatic stabilization", () =>
    Effect.gen(function*() {
      const reference = MachineTest.interpretModel(raisedModel, ["Begin"])
      assert.deepStrictEqual(reference.steps[0]?.microsteps.map(({ event }) => event), ["Begin", "Begin", "Finish"])
      assert.deepStrictEqual(reference.steps[0]?.microsteps.map(({ raisedEvents }) => raisedEvents), [
        ["Finish"],
        [],
        []
      ])
      assert.deepStrictEqual(reference.final.activePaths, ["idle"])

      const trace = yield* MachineTest.run(MachineTest.compileModel(raisedModel), { events: [event("Begin")] })
      yield* MachineTest.verifyModel(raisedModel, trace)
      assert.deepStrictEqual(trace.steps[0]?.plan.microsteps.map(({ event }) => event._tag), [
        "Begin",
        "Begin",
        "Finish"
      ])
    }))

  it("rejects public/internal collisions and undeclared raises", () => {
    assert.throws(
      () => MachineTest.compileModel({ ...raisedModel, internalEvents: ["Begin"] }),
      /invalid or duplicate internal event/
    )
    assert.throws(
      () =>
        MachineTest.compileModel({
          ...raisedModel,
          transitions: [{ ...raisedModel.transitions[0]!, raises: ["Missing"] }]
        }),
      /unknown raised event/
    )
  })
})
