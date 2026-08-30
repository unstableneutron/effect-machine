import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { parseTlcDot } from "../src/index.js"

const dot = String.raw`digraph DiskGraph {
  1 [label="/\ mode = \"idle\"\n/\ count = 0", style=filled]
  2 [label="/\ mode = \"running\"\n/\ count = 1"]
  1 -> 2 [label="Step"]
}`

describe("TLC DOT decoding", () => {
  it("decodes assignments, initial states, and canonical action labels", async () => {
    const graph = await Effect.runPromise(parseTlcDot(dot, {
      variables: ["mode", "count"],
      actionLabels: { Step: { event: "Increment", amount: 1 } }
    }))
    expect(graph.states).toHaveLength(2)
    expect(graph.initial).toHaveLength(1)
    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]?.action).toEqual({ amount: 1, event: "Increment" })
  })

  it("fails closed when the variable contract changes", async () => {
    await expect(Effect.runPromise(parseTlcDot(dot, { variables: ["mode", "missing"] }))).rejects.toMatchObject({
      _tag: "EffectMachineTlaDotError"
    })
  })

  it("projects action labels into separately compared edge observations", async () => {
    const graph = await Effect.runPromise(parseTlcDot(dot, {
      variables: ["mode", "count"],
      actionLabels: { Step: { action: { event: "Increment" }, observation: { changed: true } } },
      edge: (label) => label as { readonly action: unknown; readonly observation: unknown }
    }))
    expect(graph.edges[0]).toMatchObject({
      action: { event: "Increment" },
      observation: { changed: true }
    })
  })
})
