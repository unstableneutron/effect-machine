import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { compareGraphs, makeGraph } from "../src/index.js"

const graph = (action: string, extraState = false) =>
  Effect.runPromise(makeGraph({
    initial: [{ count: 0 }],
    states: [{ count: 0 }, { count: 1 }, ...(extraState ? [{ count: 2 }] : [])],
    edges: [{ source: { count: 0 }, target: { count: 1 }, action, observation: { handled: true } }]
  }))

describe("canonical graphs", () => {
  it("deduplicates relation members and hashes deterministically", async () => {
    const first = await graph("Increment")
    const second = await graph("Increment")
    expect(first.hash).toBe(second.hash)
    expect(compareGraphs(first, second).equivalent).toBe(true)
  })

  it("reports exact state and labeled-edge sabotage", async () => {
    const expected = await graph("Increment")
    const actual = await graph("CorruptedIncrement", true)
    const comparison = compareGraphs(expected, actual)
    expect(comparison.equivalent).toBe(false)
    expect(comparison.difference.unexpectedStates).toHaveLength(1)
    expect(comparison.difference.missingEdges).toHaveLength(1)
    expect(comparison.difference.unexpectedEdges).toHaveLength(1)
  })

  it("rejects dangling edges", async () => {
    await expect(Effect.runPromise(makeGraph({
      initial: [0],
      states: [0],
      edges: [{ source: 0, target: 1, action: "Go" }]
    }))).rejects.toMatchObject({ reason: "missing-target" })
  })
})
