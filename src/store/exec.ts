import { execFile, type ExecFileOptions } from "node:child_process"
import { promisify } from "node:util"

const base = promisify(execFile)

// Default ceiling for git and forge CLIs. A hung network call fails instead of holding a lock forever.
export const EXEC_TIMEOUT_MS = 120_000

// Counts spawned processes so tests can assert that a read did not shell out.
export const execStats = { calls: 0 }

type Options = Omit<ExecFileOptions, "encoding">

// execFile with a timeout and no interactive prompts. Callers can override either per call.
export function runFile(file: string, args: readonly string[], options: Options & { encoding: "buffer" }): Promise<{ stdout: Buffer; stderr: Buffer }>
export function runFile(file: string, args: readonly string[], options?: Options & { encoding?: BufferEncoding }): Promise<{ stdout: string; stderr: string }>
export function runFile(file: string, args: readonly string[], options: Options & { encoding?: BufferEncoding | "buffer" } = {}): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> {
  execStats.calls++
  return base(file, [...args], {
    timeout: EXEC_TIMEOUT_MS,
    ...options,
    env: { GIT_TERMINAL_PROMPT: "0", ...process.env, ...options.env },
  } as ExecFileOptions & { encoding: BufferEncoding })
}
