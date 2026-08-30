/**
 * Strict, deterministic encoding for values that cross the verifier boundary.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { createHash } from "node:crypto"

/**
 * A value with one deterministic JSON representation.
 *
 * @category models
 * @since 0.31.0
 */
export type PortableValue = null | boolean | number | string | ReadonlyArray<PortableValue> | PortableObject

/**
 * A portable object whose own enumerable string properties are portable.
 *
 * @category models
 * @since 0.31.0
 */
export interface PortableObject {
  readonly [key: string]: PortableValue
}

/**
 * Resource limits applied while validating a portable value.
 *
 * @category models
 * @since 0.31.0
 */
export interface PortableValueLimits {
  readonly maxDepth?: number
  readonly maxNodes?: number
}

/**
 * Raised when a value cannot be encoded without implementation-specific
 * JavaScript semantics.
 *
 * @category errors
 * @since 0.31.0
 */
export class PortableValueError extends Data.TaggedError("EffectMachineTlaPortableValueError")<{
  readonly path: string
  readonly reason:
    | "accessor"
    | "bigint"
    | "cycle"
    | "depth"
    | "function"
    | "hole"
    | "non-enumerable"
    | "non-finite-number"
    | "non-plain-object"
    | "nodes"
    | "symbol"
    | "undefined"
  readonly message: string
}> {}

const defaultLimits = {
  maxDepth: 128,
  maxNodes: 100_000
} as const

const validateLimit = (name: keyof PortableValueLimits, value: number): void => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new PortableValueError({
      path: "$",
      reason: name === "maxDepth" ? "depth" : "nodes",
      message: `Expected ${name} to be a positive safe integer`
    })
  }
}

const propertyPath = (parent: string, key: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`

/** @internal */
export const unsafeCanonicalize = (input: unknown, limits: PortableValueLimits = {}): PortableValue => {
  const maxDepth = limits.maxDepth ?? defaultLimits.maxDepth
  const maxNodes = limits.maxNodes ?? defaultLimits.maxNodes
  validateLimit("maxDepth", maxDepth)
  validateLimit("maxNodes", maxNodes)

  const ancestors = new WeakSet<object>()
  let nodes = 0

  const visit = (value: unknown, path: string, depth: number): PortableValue => {
    nodes += 1
    if (nodes > maxNodes) {
      throw new PortableValueError({ path, reason: "nodes", message: `Portable value exceeded ${maxNodes} nodes` })
    }
    if (depth > maxDepth) {
      throw new PortableValueError({ path, reason: "depth", message: `Portable value exceeded depth ${maxDepth}` })
    }

    if (value === null || typeof value === "boolean" || typeof value === "string") return value
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new PortableValueError({
          path,
          reason: "non-finite-number",
          message: `Expected a finite number at ${path}`
        })
      }
      return Object.is(value, -0) ? 0 : value
    }
    if (typeof value === "undefined") {
      throw new PortableValueError({ path, reason: "undefined", message: `Undefined is not portable at ${path}` })
    }
    if (typeof value === "bigint") {
      throw new PortableValueError({ path, reason: "bigint", message: `BigInt is not portable at ${path}` })
    }
    if (typeof value === "symbol") {
      throw new PortableValueError({ path, reason: "symbol", message: `Symbols are not portable at ${path}` })
    }
    if (typeof value === "function") {
      throw new PortableValueError({ path, reason: "function", message: `Functions are not portable at ${path}` })
    }

    if (ancestors.has(value)) {
      throw new PortableValueError({ path, reason: "cycle", message: `Portable value contains a cycle at ${path}` })
    }
    ancestors.add(value)
    try {
      if (Array.isArray(value)) {
        const items: Array<PortableValue> = []
        for (let index = 0; index < value.length; index += 1) {
          if (!(index in value)) {
            throw new PortableValueError({
              path: `${path}[${index}]`,
              reason: "hole",
              message: `Sparse arrays are not portable at ${path}[${index}]`
            })
          }
          items.push(visit(value[index], `${path}[${index}]`, depth + 1))
        }
        return items
      }

      const prototype = Object.getPrototypeOf(value)
      if (prototype !== Object.prototype && prototype !== null) {
        throw new PortableValueError({
          path,
          reason: "non-plain-object",
          message: `Expected a plain object at ${path}`
        })
      }

      const entries: Array<readonly [string, PortableValue]> = []
      const descriptors = Object.getOwnPropertyDescriptors(value)
      for (const key of Reflect.ownKeys(descriptors)) {
        if (typeof key === "symbol") {
          throw new PortableValueError({
            path,
            reason: "symbol",
            message: `Symbol property is not portable at ${path}`
          })
        }
        const descriptor = descriptors[key]!
        const childPath = propertyPath(path, key)
        if (descriptor.enumerable !== true) {
          throw new PortableValueError({
            path: childPath,
            reason: "non-enumerable",
            message: `Non-enumerable property is not portable at ${childPath}`
          })
        }
        if (!("value" in descriptor)) {
          throw new PortableValueError({
            path: childPath,
            reason: "accessor",
            message: `Accessor property is not portable at ${childPath}`
          })
        }
        entries.push([key, visit(descriptor.value, childPath, depth + 1)])
      }
      entries.sort(([left], [right]) => left.localeCompare(right))
      return Object.fromEntries(entries)
    } finally {
      ancestors.delete(value)
    }
  }

  return visit(input, "$", 0)
}

/**
 * Validates and recursively orders a value for deterministic hashing.
 *
 * @category encoding
 * @since 0.31.0
 */
export const canonicalize = (
  input: unknown,
  limits?: PortableValueLimits
): Effect.Effect<PortableValue, PortableValueError> =>
  Effect.try({
    try: () => unsafeCanonicalize(input, limits),
    catch: (cause) =>
      cause instanceof PortableValueError
        ? cause
        : new PortableValueError({ path: "$", reason: "non-plain-object", message: String(cause) })
  })

/**
 * Serializes an already portable value with stable object-key ordering.
 *
 * @category encoding
 * @since 0.31.0
 */
export const stringify = (value: PortableValue): string => JSON.stringify(value)

/**
 * Produces a SHA-256 digest of an already portable value.
 *
 * @category encoding
 * @since 0.31.0
 */
export const hash = (value: PortableValue): string => createHash("sha256").update(stringify(value)).digest("hex")
