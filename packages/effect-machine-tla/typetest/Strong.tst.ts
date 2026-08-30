import { expect } from "tstyche"
import { StrongExpr, type StrongExpression, type StrongModel, verifyStrongModel } from "../src/index.js"

const expression = StrongExpr.add(StrongExpr.variable("count"), StrongExpr.event("amount"))
expect(expression).type.toBe<StrongExpression>()

const model = {
  name: "TypedCounter",
  controls: ["idle"],
  variables: [{ name: "count", values: [0, 1] }],
  events: [{ name: "Increment", payloads: [{ amount: 1 }] }],
  initial: { control: "idle", values: { count: 0 } },
  transitions: [{ source: "idle", event: "Increment", updates: { count: expression } }]
} satisfies StrongModel

const verification = verifyStrongModel(model, {
  jar: "tla2tools.jar",
  plannerVersion: "0.31.0",
  tlcVersion: "1.8.0"
})

expect(verification).type.not.toBe<Promise<unknown>>()
