/**
 * Resource-bounded TLC process execution.
 *
 * @since 0.31.0
 */

import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import { spawn } from "node:child_process"

/**
 * Bounded TLC process configuration.
 *
 * @category models
 * @since 0.31.0
 */
export interface TlcRunOptions {
  readonly jar: string
  readonly arguments: ReadonlyArray<string>
  readonly cwd: string
  readonly java?: string
  readonly maxHeap?: string
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly environment?: Readonly<Record<string, string>>
}

/**
 * Completed TLC process evidence. A non-zero exit code is retained for the
 * verifier to classify as a proof result rather than an operational failure.
 *
 * @category models
 * @since 0.31.0
 */
export interface TlcRunResult {
  readonly command: string
  readonly arguments: ReadonlyArray<string>
  readonly exitCode: number
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
}

/**
 * Raised only when TLC could not produce a bounded process result.
 *
 * @category errors
 * @since 0.31.0
 */
export class TlcRunError extends Data.TaggedError("EffectMachineTlaRunError")<{
  readonly reason: "configuration" | "launch" | "output-limit" | "timeout"
  readonly command: string
  readonly message: string
  readonly output: string | undefined
}> {}

const validatePositiveInteger = (name: string, value: number): void => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TlcRunError({
      reason: "configuration",
      command: "java",
      message: `Expected ${name} to be a positive safe integer`,
      output: undefined
    })
  }
}

const decode = (chunks: ReadonlyArray<Buffer>): string => Buffer.concat(chunks).toString("utf8")

/**
 * Executes `tla2tools.jar` with bounded time and captured output.
 *
 * @category verification
 * @since 0.31.0
 */
export const runTlc = (options: TlcRunOptions): Effect.Effect<TlcRunResult, TlcRunError> =>
  Effect.suspend(() => {
    const command = options.java ?? "java"
    const timeoutMs = options.timeoutMs ?? 60_000
    const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024
    try {
      validatePositiveInteger("timeoutMs", timeoutMs)
      validatePositiveInteger("maxOutputBytes", maxOutputBytes)
      if (options.jar.trim().length === 0 || options.cwd.trim().length === 0) {
        throw new TlcRunError({
          reason: "configuration",
          command,
          message: "TLC jar and working directory must be non-empty",
          output: undefined
        })
      }
    } catch (cause) {
      return Effect.fail(cause as TlcRunError)
    }

    return Effect.callback<TlcRunResult, TlcRunError>((resume) => {
      const args = [`-Xmx${options.maxHeap ?? "4G"}`, "-jar", options.jar, ...options.arguments]
      const started = Date.now()
      const stdout: Array<Buffer> = []
      const stderr: Array<Buffer> = []
      let bytes = 0
      let finished = false
      let failure: TlcRunError | undefined
      const child = spawn(command, args, {
        cwd: options.cwd,
        env: options.environment === undefined ? process.env : { ...process.env, ...options.environment },
        stdio: ["ignore", "pipe", "pipe"]
      })

      const complete = (effect: Effect.Effect<TlcRunResult, TlcRunError>): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resume(effect)
      }
      const capture = (target: Array<Buffer>, chunk: Buffer | string): void => {
        if (failure !== undefined) return
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        bytes += buffer.byteLength
        if (bytes > maxOutputBytes) {
          failure = new TlcRunError({
            reason: "output-limit",
            command,
            message: `TLC output exceeded ${maxOutputBytes} bytes`,
            output: `${decode(stdout)}${decode(stderr)}`
          })
          child.kill("SIGKILL")
          return
        }
        target.push(buffer)
      }
      child.stdout.on("data", (chunk: Buffer | string) => capture(stdout, chunk))
      child.stderr.on("data", (chunk: Buffer | string) => capture(stderr, chunk))
      child.on("error", (cause) =>
        complete(Effect.fail(
          new TlcRunError({
            reason: "launch",
            command,
            message: cause.message,
            output: undefined
          })
        )))
      child.on("close", (exitCode, signal) => {
        if (failure !== undefined) {
          complete(Effect.fail(failure))
          return
        }
        complete(Effect.succeed({
          command,
          arguments: args,
          exitCode: exitCode ?? -1,
          signal,
          stdout: decode(stdout),
          stderr: decode(stderr),
          durationMs: Date.now() - started
        }))
      })
      const timer = setTimeout(() => {
        failure = new TlcRunError({
          reason: "timeout",
          command,
          message: `TLC exceeded ${timeoutMs}ms`,
          output: `${decode(stdout)}${decode(stderr)}`
        })
        child.kill("SIGKILL")
      }, timeoutMs)

      return Effect.sync(() => {
        clearTimeout(timer)
        if (!finished) child.kill("SIGKILL")
      })
    })
  })
