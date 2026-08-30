import { Machine } from "@typeonce/effect-machine"
import { MachineTest } from "@typeonce/effect-machine/testing"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { verifyExploration } from "../src/index.js"

class Counter extends Schema.TaggedClass<Counter>("TlaCounter")("Counter", {
  count: Schema.Int
}) {}

class Increment extends Schema.TaggedClass<Increment>("TlaIncrement")("Increment", {}) {}
class Reset extends Schema.TaggedClass<Reset>("TlaReset")("Reset", {}) {}

const States = Machine.states({ counter: Counter })
const machine = Machine.make({
  states: States.states,
  events: Machine.events(Increment, Reset),
  initial: (to) => to.counter().resolve(({ target }) => target.decoded(new Counter({ count: 0 })))
}).handle({
  counter: {
    on: {
      Increment: (to) =>
        to.full.counter().resolve(({ state, target }) => target.decoded(new Counter({ count: state.count + 1 }))),
      Reset: (to) => to.full.counter().resolve(({ target }) => target.decoded(new Counter({ count: 0 })))
    }
  }
})

const events = ({ snapshot }: MachineTest.ExplorationStateContext<typeof machine>) =>
  snapshot.value.count < 2 ? [new Increment({})] : [new Reset({})]

const options = {
  backend: { name: "@typeonce/effect-machine", version: "0.31.0" },
  machine: { name: "counter", revision: 1 },
  domain: { counts: [0, 1, 2], events: ["Increment", "Reset"] },
  state: ({ node }: { readonly node: MachineTest.ExplorationNode<typeof machine, number> }) => ({
    configuration: node.configuration,
    count: node.snapshot.value.count
  }),
  action: ({ edge }: { readonly edge: MachineTest.ExplorationEdge<typeof machine> }) => ({
    event: edge.event._tag
  }),
  now: () => new Date("2026-08-29T00:00:00.000Z")
} as const

describe("observational verification", () => {
  it("retains a complete claim relative to the supplied finite domain", async () => {
    const result = await Effect.runPromise(verifyExploration(
      MachineTest.explore(machine, {
        events,
        stateKey: ({ snapshot }) => snapshot.value.count
      }),
      options
    ))
    expect(result.certificate).toMatchObject({
      mode: "bounded-observational",
      completeness: { _tag: "Complete" },
      states: 3,
      edges: 3,
      plannedTransitions: 3
    })
    expect(result.certificate.certificateSha256).toHaveLength(64)
  })

  it("never reports complete after a hard limit", async () => {
    const result = await Effect.runPromise(verifyExploration(
      MachineTest.explore(machine, {
        events,
        stateKey: ({ snapshot }) => snapshot.value.count,
        limits: { maxDepth: 0 }
      }),
      options
    ))
    expect(result.certificate.completeness).toEqual({ _tag: "Truncated", reasons: ["depth"] })
  })

  it("rejects a state projection that merges explored nodes", async () => {
    await expect(Effect.runPromise(verifyExploration(
      MachineTest.explore(machine, {
        events,
        stateKey: ({ snapshot }) => snapshot.value.count
      }),
      { ...options, state: () => ({ merged: true }) }
    ))).rejects.toMatchObject({ reason: "collision" })
  })
})
