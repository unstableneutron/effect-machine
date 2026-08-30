import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { canonicalize, PortableValueError, stringify } from "../src/index.js"

describe("portable canonical values", () => {
  it("orders object keys and normalizes negative zero", async () => {
    const value = await Effect.runPromise(canonicalize({ z: -0, a: { y: 2, x: 1 } }))
    expect(stringify(value)).toBe("{\"a\":{\"x\":1,\"y\":2},\"z\":0}")
  })

  it("rejects implementation-specific values with an exact path", async () => {
    await expect(Effect.runPromise(canonicalize({ nested: { value: undefined } }))).rejects.toMatchObject(
      {
        _tag: "EffectMachineTlaPortableValueError",
        path: "$.nested.value",
        reason: "undefined"
      } satisfies Partial<PortableValueError>
    )
    await expect(Effect.runPromise(canonicalize(new Date()))).rejects.toMatchObject({
      reason: "non-plain-object"
    })
  })

  it("rejects cycles and sparse arrays", async () => {
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    await expect(Effect.runPromise(canonicalize(cyclic))).rejects.toMatchObject({ reason: "cycle" })

    const sparse = new Array(2)
    sparse[1] = "present"
    await expect(Effect.runPromise(canonicalize(sparse))).rejects.toMatchObject({ reason: "hole" })
  })
})
