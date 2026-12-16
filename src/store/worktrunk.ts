import { mkdir } from "node:fs/promises"
import path from "node:path"
import { writeAtomic } from "./atomic.ts"
import { readOptional } from "./optional.ts"

import { runFile as run } from "./exec.ts"

/** Project Worktrunk config path (relative to a clone). */
export const WORKTRUNK_PROJECT_CONFIG = path.join(".config", "wt.toml")

/** Command Worktrunk runs to copy gitignored files (.env, caches, …) into a new worktree. */
export const COPY_IGNORED_STEP = "wt step copy-ignored"

const COPY_IGNORED_MARKER = "wt step copy-ignored"
const COPY_IGNORED_LINE = 'copy = "wt step copy-ignored"'
const COPY_IGNORED_ALT_LINE = 'chief-copy = "wt step copy-ignored"'
const COPY_IGNORED_COMMENT =
  "# Managed by opencode-chief-of-staff: copy gitignored files (.env, caches) into new worktrees.\n"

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
  switchFlags.clear()
}

// `wt switch --help` is read once per command. `--path` is experimental and missing from older builds.
const switchFlags = new Map<string, Promise<{ path: boolean; configSet: boolean }>>()

function switchFlagsOf(command: string) {
  let known = switchFlags.get(command)
  if (!known) {
    known = runner(command, ["switch", "--help"]).then(
      ({ stdout, stderr }) => {
        const help = `${stdout}\n${stderr}`
        return { path: /^\s+--path\b/m.test(help), configSet: /^\s+--config-set\b/m.test(help) }
      },
      () => ({ path: true, configSet: false }),
    )
    switchFlags.set(command, known)
  }
  return known
}

export function unsupportedWorktreePlacementMessage(command: string) {
  return (
    `The Worktrunk CLI (${JSON.stringify(command)}) supports neither \`wt switch --path\` nor \`--config-set\`, `
    + "so the plugin cannot place worktrees on the paths.worktree layout. "
    + "Upgrade Worktrunk (for example `brew upgrade worktrunk`) or set git.worktrees to \"git\"."
  )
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

export type CopyIgnoredHookStatus = "created" | "updated" | "unchanged"

/**
 * Ensure a clone's `.config/wt.toml` has a post-start hook that runs `wt step copy-ignored`.
 * Idempotent: leaves the file alone when that step is already configured.
 * Manual `wt switch` then copies gitignored files; the plugin still uses `--no-hooks` and
 * calls {@link wtCopyIgnored} itself after creating a worktree.
 */
export async function ensureWorktrunkCopyIgnoredHook(clone: string): Promise<CopyIgnoredHookStatus> {
  const file = path.join(clone, WORKTRUNK_PROJECT_CONFIG)
  const existing = await readOptional(file)
  if (existing !== undefined && existing.includes(COPY_IGNORED_MARKER)) return "unchanged"

  const body =
    existing === undefined || !existing.trim()
      ? `${COPY_IGNORED_COMMENT}[post-start]\n${COPY_IGNORED_LINE}\n`
      : mergeCopyIgnoredHook(existing)

  await mkdir(path.dirname(file), { recursive: true })
  await writeAtomic(file, body)
  return existing === undefined || !existing.trim() ? "created" : "updated"
}

function mergeCopyIgnoredHook(existing: string): string {
  const lines = existing.split(/\r?\n/)
  let postStart = -1
  let pipeline = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line === "[[post-start]]") {
      pipeline = true
      break
    }
    if (line === "[post-start]") {
      postStart = i
      break
    }
  }

  if (pipeline) {
    const base = existing.endsWith("\n") ? existing : `${existing}\n`
    return `${base}\n${COPY_IGNORED_COMMENT}[[post-start]]\n${COPY_IGNORED_LINE}\n`
  }

  if (postStart >= 0) {
    let end = postStart + 1
    while (end < lines.length && !/^\s*\[/.test(lines[end]!)) end++
    const hasCopyKey = lines.slice(postStart + 1, end).some((line) => /^\s*copy\s*=/.test(line))
    lines.splice(postStart + 1, 0, hasCopyKey ? COPY_IGNORED_ALT_LINE : COPY_IGNORED_LINE)
    const joined = lines.join("\n")
    return joined.endsWith("\n") ? joined : `${joined}\n`
  }

  const base = existing.endsWith("\n") ? existing : `${existing}\n`
  return `${base}\n${COPY_IGNORED_COMMENT}[post-start]\n${COPY_IGNORED_LINE}\n`
}

export type WtCopyIgnoredResult = {
  ok: boolean
  detail?: string
}

/**
 * Copy gitignored files from the primary worktree into `worktree`.
 * Used after `wt switch --no-hooks` so agent automation still gets `.env` and caches.
 */
export async function wtCopyIgnored(input: {
  command: string
  worktree: string
}): Promise<WtCopyIgnoredResult> {
  await assertWorktrunk(input.command)
  const args = ["-C", input.worktree, "step", "copy-ignored", "--format=json"]
  try {
    await runner(input.command, args)
    return { ok: true }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, detail }
  }
}

/**
 * Create or adopt a worktree via Worktrunk.
 * Uses documented automation flags: -C, --no-cd, --no-hooks, --yes, --format=json, optional --create/--base.
 * The target path goes through `--path`. Builds without it get the same literal path through
 * `--config-set 'worktree-path = "<path>"'`; builds with neither are refused.
 * Hooks are skipped so agent automation does not hang on project-hook approvals; chief installDeps remains the install path.
 * After a create, callers should run {@link wtCopyIgnored} (and keep `.config/wt.toml` via {@link ensureWorktrunkCopyIgnoredHook}).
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
  ]
  const flags = await switchFlagsOf(input.command)
  if (flags.path) args.push("--path", input.path)
  else if (flags.configSet) args.push("--config-set", `worktree-path = ${JSON.stringify(input.path)}`)
  else throw new Error(unsupportedWorktreePlacementMessage(input.command))
  if (input.create) {
    args.push("--create")
    if (input.base) args.push("--base", input.base)
  }
  args.push(input.branch)
  const { stdout } = await runner(input.command, args)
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
  const { stdout } = await runner(input.command, args)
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
