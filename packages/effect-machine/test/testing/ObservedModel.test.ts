import { assert, describe, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { MachineTest } from "../../src/testing/index.js"

const event = (_tag: string): { readonly _tag: string } => ({ _tag })

const model: MachineTest.FiniteModel = {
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

describe("MachineTest finite observations", () => {
  it.effect("matches emissions and bounded child commands without executing them", () =>
    Effect.gen(function*() {
      const reference = MachineTest.interpretModel(model, ["Dispatch"])
      assert.deepStrictEqual(reference.steps[0]?.microsteps[0]?.emittedEvents, ["Published"])
      assert.deepStrictEqual(reference.steps[0]?.microsteps[0]?.commands, [
        { _tag: "SendTo", child: "worker-0", event: "Work" },
        { _tag: "Stop", child: "worker-1" }
      ])
      assert.deepStrictEqual(reference.steps[0]?.emittedEvents, ["Published"])
      assert.deepStrictEqual(reference.steps[0]?.commands, [
        { _tag: "SendTo", child: "worker-0", event: "Work" },
        { _tag: "Stop", child: "worker-1" }
      ])

      const trace = yield* MachineTest.run(MachineTest.compileModel(model), { events: [event("Dispatch")] })
      yield* MachineTest.verifyModel(model, trace)
      assert.deepStrictEqual(trace.steps[0]?.plan.emittedEvents.map(({ _tag }) => _tag), ["Published"])
      assert.strictEqual(trace.steps[0]?.plan.commands.length, 2)
    }))

  it.effect("retains startup commands and emissions without running child work", () =>
    Effect.gen(function*() {
      const reference = MachineTest.interpretModel(startupModel, [])
      assert.deepStrictEqual(reference.initial.emittedEvents, ["Started"])
      assert.deepStrictEqual(reference.initial.commands, [
        { _tag: "SendTo", child: "worker-0", event: "Initialize" }
      ])

      const trace = yield* MachineTest.run(MachineTest.compileModel(startupModel), { events: [] })
      yield* MachineTest.verifyModel(startupModel, trace)
      assert.deepStrictEqual(trace.initial.plan.emittedEvents.map(({ _tag }) => _tag), ["Started"])
      assert.strictEqual(trace.initial.plan.commands.length, 1)
    }))

  it.effect("detects aggregate observation sabotage even when microsteps remain correct", () =>
    Effect.gen(function*() {
      const trace = yield* MachineTest.run(MachineTest.compileModel(model), { events: [event("Dispatch")] })
      const step = trace.steps[0]!
      const sabotagedStep = {
        ...trace,
        steps: [{ ...step, plan: { ...step.plan, commands: [], emittedEvents: [] } }]
      } as typeof trace
      const stepError = yield* MachineTest.verifyModel(model, sabotagedStep).pipe(Effect.flip)
      assert.isTrue(stepError.mismatches.some(({ field }) => field === "step.plan.commands"))
      assert.isTrue(stepError.mismatches.some(({ field }) => field === "step.plan.emittedEvents"))

      const startup = yield* MachineTest.run(MachineTest.compileModel(startupModel), { events: [] })
      const sabotagedStartup = {
        ...startup,
        initial: {
          ...startup.initial,
          plan: { ...startup.initial.plan, commands: [], emittedEvents: [] }
        }
      } as typeof startup
      const startupError = yield* MachineTest.verifyModel(startupModel, sabotagedStartup).pipe(Effect.flip)
      assert.isTrue(startupError.mismatches.some(({ field }) => field === "initial.plan.commands"))
      assert.isTrue(startupError.mismatches.some(({ field }) => field === "initial.plan.emittedEvents"))
    }))

  it("rejects undeclared observations and unbounded child manifests", () => {
    assert.throws(
      () => MachineTest.compileModel({ ...model, emittedEvents: [], transitions: model.transitions }),
      /unknown emitted event/
    )
    assert.throws(
      () => MachineTest.compileModel({ ...model, children: [] }),
      /unknown child/
    )
    assert.throws(
      () => MachineTest.compileModel({ ...model, children: Array.from({ length: 33 }, (_, index) => `c${index}`) }),
      /at most 32/
    )
    assert.throws(
      () =>
        MachineTest.compileModel({
          ...model,
          transitions: [{
            ...model.transitions[0]!,
            commands: [{ _tag: "SendTo", child: "worker-0", event: "" }]
          }]
        }),
      /invalid event tag/
    )
    assert.throws(
      () =>
        MachineTest.compileModel({
          ...model,
          transitions: [{
            ...model.transitions[0]!,
            commands: [null]
          }]
        } as unknown as MachineTest.FiniteModel),
      /invalid child command/
    )
  })
})
