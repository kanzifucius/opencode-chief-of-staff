import { execFile } from "node:child_process"
import path from "node:path"
import { promisify } from "node:util"
import { exists } from "./state.ts"

const run = promisify(execFile)

export type InstallStatus = "pass" | "fail" | "skipped"

export type InstallResult = {
  status: InstallStatus
  command?: string
  detail?: string
}

export type InstallRunner = (cwd: string, command: string) => Promise<{ code: number; stdout: string; stderr: string }>

// Default timeout for dependency installs (network + compile can be slow).
export const INSTALL_TIMEOUT_MS = 10 * 60 * 1000

const LOCK_COMMANDS: readonly { file: string; command: string }[] = [
  { file: "bun.lock", command: "bun install" },
  { file: "bun.lockb", command: "bun install" },
  { file: "pnpm-lock.yaml", command: "pnpm install" },
  { file: "yarn.lock", command: "yarn install" },
  { file: "package-lock.json", command: "npm ci" },
  { file: "Cargo.toml", command: "cargo fetch" },
  { file: "go.mod", command: "go mod download" },
  { file: "pyproject.toml", command: "pip install -e ." },
  { file: "requirements.txt", command: "pip install -r requirements.txt" },
]

// Prefer an explicit per-repo settings.install; otherwise pick a lockfile-based default.
export async function detectInstallCommand(dir: string, explicit?: string) {
  const given = explicit?.trim()
  if (given) return given
  for (const entry of LOCK_COMMANDS) {
    if (await exists(path.join(dir, entry.file))) return entry.command
  }
  return undefined
}

export async function defaultInstallRunner(cwd: string, command: string) {
  try {
    const result = await run("sh", ["-c", command], {
      cwd,
      timeout: INSTALL_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, CI: process.env.CI ?? "1" },
    })
    return { code: 0, stdout: result.stdout?.toString() ?? "", stderr: result.stderr?.toString() ?? "" }
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string; message?: string; killed?: boolean }
    if (err.killed) {
      return {
        code: err.code ?? 1,
        stdout: err.stdout?.toString() ?? "",
        stderr: `Install timed out after ${INSTALL_TIMEOUT_MS / 1000}s.`,
      }
    }
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout?.toString() ?? "",
      stderr: (err.stderr?.toString() || err.message || String(error)).trim(),
    }
  }
}

function truncate(text: string, max = 400) {
  const cleaned = text.replace(/\s+/g, " ").trim()
  if (cleaned.length <= max) return cleaned
  return `${cleaned.slice(0, max - 1)}…`
}

// Runs the install command in a worktree. `skipped` when there is nothing to run.
export async function installInWorktree(input: {
  cwd: string
  command?: string
  run?: InstallRunner
}): Promise<InstallResult> {
  const command = await detectInstallCommand(input.cwd, input.command)
  if (!command) {
    return {
      status: "skipped",
      detail: "No install command found (no settings.install and no known lockfile).",
    }
  }
  const runner = input.run ?? defaultInstallRunner
  const result = await runner(input.cwd, command)
  if (result.code === 0) {
    return { status: "pass", command, detail: truncate(result.stdout || result.stderr || "ok") }
  }
  const detail = truncate(result.stderr || result.stdout || `exit ${result.code}`)
  return { status: "fail", command, detail }
}

export function installLine(result: InstallResult) {
  if (result.status === "pass")
    return `Install: pass (${result.command}).`
  if (result.status === "fail")
    return `Install: fail (${result.command}). ${result.detail ?? ""}`.trim()
  return `Install: skipped. ${result.detail ?? ""}`.trim()
}

export const isInstallStatus = (value: string): value is InstallStatus =>
  value === "pass" || value === "fail" || value === "skipped"
