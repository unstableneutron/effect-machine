import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { resolveStrongModel, StrongExpr, type StrongModel, verifyStrongModel } from "../src/index.js"

const counter: StrongModel = {
  name: "StrongCounter",
  controls: ["idle", "active"],
  variables: [{ name: "count", values: [0, 1, 2] }],
  events: [
    { name: "Start", payloads: [{}] },
    { name: "Increment", payloads: [{ amount: 1 }] },
    { name: "Reset", payloads: [{}] }
  ],
  initial: { control: "idle", values: { count: 0 } },
  transitions: [
    { source: "idle", event: "Start", target: "active" },
    {
      source: "active",
      event: "Increment",
      guard: StrongExpr.lessThan(StrongExpr.variable("count"), StrongExpr.literal(2)),
      updates: { count: StrongExpr.add(StrongExpr.variable("count"), StrongExpr.event("amount")) }
    },
    { source: "active", event: "Reset", target: "idle", updates: { count: StrongExpr.literal(0) } }
  ],
  invariants: [{
    name: "count remains bounded",
    expression: StrongExpr.and(
      StrongExpr.greaterThanOrEqual(StrongExpr.variable("count"), StrongExpr.literal(0)),
      StrongExpr.lessThanOrEqual(StrongExpr.variable("count"), StrongExpr.literal(2))
    )
  }]
}

const jar = process.env.TLA2TOOLS_JAR
const java = process.env.TLA_JAVA
const realTlc = jar === undefined ? it.skip : it

const verificationOptions = () => ({
  jar: jar!,
  ...(java === undefined ? {} : { java }),
  ...(process.env.LD_LIBRARY_PATH === undefined
    ? {}
    : { environment: { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } }),
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0",
  timeoutMs: 60_000,
  now: () => new Date("2026-08-29T00:00:00.000Z")
})

describe("strong finite verification", () => {
  it("resolves deterministic domains and budgets", async () => {
    const resolved = await Effect.runPromise(resolveStrongModel(counter))
    expect(resolved.estimates).toEqual({ states: 6, inputs: 3, transitions: 18 })
    expect(resolved.inputs.map(({ label }) => label)).toEqual(["Input_0_0", "Input_1_0", "Input_2_0"])
  })

  realTlc("proves invariants and compares the TLC and Effect planner graphs exactly", async () => {
    const result = await Effect.runPromise(verifyStrongModel(counter, verificationOptions()))
    expect(result.certificate).toMatchObject({
      mode: "finite-tla-planner-equivalence",
      status: "equivalent",
      proof: { passed: true },
      equivalence: {
        attempted: true,
        equivalent: true,
        plannerStates: 4,
        tlcStates: 4,
        plannerEdges: 12,
        tlcEdges: 12
      }
    })
    expect(result.comparison?.equivalent).toBe(true)
  }, 60_000)

  realTlc("returns a proof-failure certificate before planner exploration", async () => {
    const unsafe: StrongModel = {
      ...counter,
      name: "OutOfDomainCounter",
      variables: [{ name: "count", values: [0, 1] }],
      transitions: [{
        source: "idle",
        event: "Increment",
        updates: { count: StrongExpr.add(StrongExpr.variable("count"), StrongExpr.literal(1)) }
      }]
    }
    const result = await Effect.runPromise(verifyStrongModel(unsafe, verificationOptions()))
    expect(result.certificate.status).toBe("proof-failed")
    expect(result.certificate.proof.passed).toBe(false)
    expect(result.certificate.equivalence).toBeNull()
    expect(result.plannerGraph).toBeUndefined()
  }, 60_000)
})
