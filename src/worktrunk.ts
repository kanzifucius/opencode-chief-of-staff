import { execFile } from "node:child_process"
import { promisify } from "node:util"

const run = promisify(execFile)

export type WorktreeBackend = "git" | "worktrunk"

export type WtRunner = (
  command: string,
  args: readonly string[],
) => Promise<{ stdout: string; stderr: string }>

const defaultRunner: WtRunner = async (command, args) => {
  try {
    const result = await run(command, [...args], { maxBuffer: 4 * 1024 * 1024 })
    return { stdout: result.stdout.trim(), stderr: (result.stderr ?? "").trim() }
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string }
    const detail = err.stderr?.trim() || err.message || String(error)
    const stdout = err.stdout?.trim() ?? ""
    const wrapped = new Error(`${command} ${args.join(" ")} failed: ${detail}`) as Error & {
      stdout?: string
      stderr?: string
    }
    wrapped.stdout = stdout
    wrapped.stderr = err.stderr?.trim() ?? ""
    throw wrapped
  }
}

let runner: WtRunner = defaultRunner

/** Test hook: replace the process runner used for Worktrunk CLI calls. */
export function setWorktrunkRunner(next: WtRunner | undefined) {
  runner = next ?? defaultRunner
}

export function worktrunkCommandOf(cfg: { worktrunkCommand?: string }) {
  const raw = (cfg.worktrunkCommand ?? "").trim()
  return raw || "wt"
}

export function missingWorktrunkMessage(command: string) {
  return (
    `git.worktrees is "worktrunk" but the Worktrunk CLI was not found (tried ${JSON.stringify(command)}). `
    + "Install Worktrunk from https://worktrunk.dev/ (for example `brew install worktrunk`), "
    + "set git.worktrunk to the full path of `wt`, or set git.worktrees to \"git\". "
    + "The plugin does not fall back to plain git when worktrunk is configured."
  )
}

/** Probe `wt --version` (or the configured command). Throws a clear message when missing. */
export async function assertWorktrunk(command: string) {
  try {
    await runner(command, ["--version"])
  } catch {
    throw new Error(missingWorktrunkMessage(command))
  }
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    const value = JSON.parse(trimmed) as unknown
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  } catch {
    // Some builds may print more than one JSON line; take the last object-looking line.
  }
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const value = JSON.parse(lines[i]!) as unknown
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      // keep scanning
    }
  }
  return undefined
}

export type WtSwitchResult = {
  path: string
  branch: string
  action?: string
  createdBranch?: boolean
  raw: Record<string, unknown>
}

/**
 * Create or adopt a worktree via Worktrunk.
 * Uses documented automation flags: -C, --no-cd, --no-hooks, --yes, --format=json, optional --path/--create/--base.
 * Hooks are skipped so agent automation does not hang on project-hook approvals; chief installDeps remains the install path.
 */
export async function wtSwitch(input: {
  command: string
  clone: string
  branch: string
  path: string
  create: boolean
  base?: string
}): Promise<WtSwitchResult> {
  await assertWorktrunk(input.command)
  const args = [
    "-C",
    input.clone,
    "switch",
    "--no-cd",
    "--no-hooks",
    "--yes",
    "--format=json",
    "--path",
    input.path,
  ]
  if (input.create) {
    args.push("--create")
    if (input.base) args.push("--base", input.base)
  }
  args.push(input.branch)
  let stdout = ""
  try {
    const result = await runner(input.command, args)
    stdout = result.stdout
  } catch (error) {
    const err = error as Error & { stdout?: string }
    // Docs: read stdout even when exit status is nonzero — a worktree may already exist.
    stdout = err.stdout ?? ""
    if (!stdout) throw error
  }
  const raw = parseJsonObject(stdout)
  if (!raw) throw new Error(`Worktrunk switch returned no JSON result. stdout was: ${stdout || "(empty)"}`)
  const pathValue = typeof raw.path === "string" ? raw.path : input.path
  const branchValue = typeof raw.branch === "string" ? raw.branch : input.branch
  return {
    path: pathValue,
    branch: branchValue,
    action: typeof raw.action === "string" ? raw.action : undefined,
    createdBranch: raw.created_branch === true,
    raw,
  }
}

export type WtRemoveResult = {
  branchOutcome?: string
  path?: string
  raw?: Record<string, unknown>
}

/**
 * Remove a worktree via Worktrunk in the foreground (waits for completion).
 * Does not pass --force: dirty trees must fail, matching the chief gates.
 */
export async function wtRemove(input: {
  command: string
  clone: string
  /** Branch name or worktree path — Worktrunk accepts either. Prefer path for precision. */
  target: string
}): Promise<WtRemoveResult> {
  await assertWorktrunk(input.command)
  const args = [
    "-C",
    input.clone,
    "remove",
    "--foreground",
    "--no-hooks",
    "--yes",
    "--format=json",
    input.target,
  ]
  let stdout = ""
  try {
    const result = await runner(input.command, args)
    stdout = result.stdout
  } catch (error) {
    const err = error as Error & { stdout?: string }
    stdout = err.stdout ?? ""
    if (!stdout) throw error
  }
  const raw = parseJsonObject(stdout)
  return {
    branchOutcome: typeof raw?.branch_outcome === "string" ? raw.branch_outcome : undefined,
    path: typeof raw?.path === "string" ? raw.path : undefined,
    raw,
  }
}

export function branchNoteFromWt(branch: string, outcome: string | undefined) {
  switch (outcome) {
    case "deleted":
      return `deleted the merged branch ${branch}`
    case "retained_unmerged":
    case "retained_checked_out":
    case "retained_raced":
    case "retained_failed":
    case "not_attempted":
    case "deferred":
      return `kept the branch ${branch}: Worktrunk reported ${outcome}`
    default:
      return outcome
        ? `kept the branch ${branch}: Worktrunk reported ${outcome}`
        : `kept the branch ${branch}: removal did not confirm deletion`
  }
}
