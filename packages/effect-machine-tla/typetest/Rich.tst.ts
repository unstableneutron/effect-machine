import { MachineTest } from "@typeonce/effect-machine/testing"
import { expect } from "tstyche"
import { RichExpr, type RichPredicate, verifyRichModel } from "../src/index.js"

const predicate = RichExpr.and(RichExpr.active("flow"), RichExpr.not(RichExpr.status("done")))
expect(predicate).type.toBe<RichPredicate>()

const model = {
  roots: [{ _tag: "Atomic", key: "idle", value: 0 }],
  initial: "idle",
  events: ["Reset"],
  transitions: []
} satisfies MachineTest.FiniteModel

const verification = verifyRichModel(model, {
  jar: "tla2tools.jar",
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0",
  invariants: [{ name: "idle", predicate: RichExpr.active("idle") }]
})

expect(verification).type.not.toBe<Promise<unknown>>()
