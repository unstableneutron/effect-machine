import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { runTlc } from "../src/index.js"

describe("bounded TLC execution", () => {
  it("returns typed configuration failures", async () => {
    await expect(Effect.runPromise(runTlc({ jar: "", arguments: [], cwd: "." }))).rejects.toMatchObject({
      _tag: "EffectMachineTlaRunError",
      reason: "configuration"
    })
  })

  it("returns typed launch failures", async () => {
    await expect(Effect.runPromise(runTlc({
      java: "definitely-not-an-effect-machine-java-command",
      jar: "missing.jar",
      arguments: [],
      cwd: ".",
      timeoutMs: 1_000
    }))).rejects.toMatchObject({
      _tag: "EffectMachineTlaRunError",
      reason: "launch"
    })
  })
})
