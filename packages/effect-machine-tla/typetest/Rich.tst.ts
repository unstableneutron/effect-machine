import { MachineTest } from "@typeonce/effect-machine/testing"
import { expect } from "tstyche"
import { RichExpr, type RichExternalOutcome, type RichPredicate, verifyRichModel } from "../src/index.js"

const predicate = RichExpr.and(RichExpr.active("flow"), RichExpr.not(RichExpr.status("done")))
expect(predicate).type.toBe<RichPredicate>()

const model = {
  roots: [{ _tag: "Atomic", key: "idle", value: 0 }],
  initial: "idle",
  events: ["Reset"],
  children: ["worker-0"],
  transitions: []
} satisfies MachineTest.FiniteModel

const outcome = {
  event: "Reset",
  source: { _tag: "Child", id: "worker-0", result: "stopped" }
} as const satisfies RichExternalOutcome

expect(outcome.source.result).type.toBe<"stopped">()

const verification = verifyRichModel(model, {
  jar: "tla2tools.jar",
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0",
  invariants: [{ name: "idle", predicate: RichExpr.active("idle") }],
  externalOutcomes: [outcome]
})

expect(verification).type.not.toBe<Promise<unknown>>()
