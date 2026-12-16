import type { Config } from "../config/resolve.ts"
import { closeTask } from "../application/close.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import {
  recoverProject,
  recoveryActions,
  type RecoveryAction,
  type RecoveryChange,
  type RecoveryReport,
  type RecoveryRequest,
} from "../store/recover.ts"

export const RECOVER_USAGE = "Usage: /chief recover [checklist|closure|worktree|orphan|dependency] [task-id]"

const REFUSED = `${RECOVER_USAGE}\nPass an action and an optional task id. Flags are refused, and this command has not changed files.`

export const recoverActions = ["checklist", "closure", "worktree", "orphan", "dependency"] as const

/** Longer spellings the old command accepted, mapped to the action they mean. */
export const recoverAliases: Record<string, RecoveryAction> = {
  "rebuild-checklist": "checklist",
  "resume-closure": "closure",
  "reassociate-worktree": "worktree",
  "resolve-orphan": "orphan",
  "reconcile-dependency": "dependency",
}

const actionNames: Record<string, RecoveryAction> = {
  checklist: "checklist",
  "rebuild-checklist": "checklist",
  closure: "closure",
  "resume-closure": "closure",
  worktree: "worktree",
  "reassociate-worktree": "worktree",
  orphan: "orphan",
  "resolve-orphan": "orphan",
  dependency: "dependency",
  "reconcile-dependency": "dependency",
}

/**
 * Applies reconcileProject remedies. /chief doctor stays read-only.
 * With no arguments, every action runs. An action name limits the pass. A task id limits it further.
 */
export async function chiefRecover(
  cfg: Pick<Config, "worktreeBackend" | "worktrunkCommand" | "completionRequirements">,
  store: Store,
  input: string | RecoveryRequest = "",
) {
  const parsed = typeof input === "string" ? parseRecoverArgs(input) : { ok: true as const, request: input }
  if (!parsed.ok) return parsed.error
  const report = await recoverProject(store, parsed.request, (task) => closeTask(cfg, store, { task }))
  return renderRecovery(report)
}

export function renderRecovery(report: RecoveryReport) {
  const applied = report.changes.filter((item) => item.outcome === "applied").length
  const skipped = report.changes.filter((item) => item.outcome === "skipped").length
  const unchanged = report.changes.filter((item) => item.outcome === "unchanged").length
  const lines = [lead(applied, skipped, unchanged)]
  for (const action of recoveryActions) {
    const group = report.changes.filter((item) => item.action === remedy(action))
    if (!group.length) continue
    lines.push("", heading(action), ...group.map((item) => `- ${item.summary}`))
  }
  lines.push("", report.consistent
    ? "Project is consistent."
    : `${report.remaining} finding${report.remaining === 1 ? "" : "s"} remain. /chief doctor lists them. This pass made no further changes.`)
  return lines.join("\n")
}

export function parseRecoverArgs(text: string): { ok: true; request: RecoveryRequest } | { ok: false; error: string } {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return { ok: true, request: {} }
  if (tokens.length > 2 || tokens.some((token) => token.startsWith("-"))) return { ok: false, error: REFUSED }
  const action = actionNames[tokens[0]]
  if (!action) return { ok: false, error: `${RECOVER_USAGE}\nUnknown action ${tokens[0]}. Use checklist, closure, worktree, orphan, or dependency.` }
  if (tokens.length === 1) return { ok: true, request: { action } }
  if (!isTaskId(tokens[1])) return { ok: false, error: `${RECOVER_USAGE}\n"${tokens[1]}" is not a task id.` }
  return { ok: true, request: { action, task: tokens[1] } }
}

function lead(applied: number, skipped: number, unchanged: number) {
  if (!applied && !skipped) return "Nothing to recover."
  const parts: string[] = []
  if (applied) parts.push(`${applied} applied`)
  if (skipped) parts.push(`${skipped} left in place`)
  if (unchanged) parts.push(`${unchanged} already settled`)
  return `${parts.join(", ")}.`
}

function remedy(action: RecoveryAction): RecoveryChange["action"] {
  switch (action) {
    case "worktree":
      return "reassociate-worktree"
    case "closure":
      return "resume-closure"
    case "dependency":
      return "reconcile-dependency"
    case "checklist":
      return "rebuild-checklist"
    case "orphan":
      return "resolve-orphan"
    default: {
      const never: never = action
      return never
    }
  }
}

function heading(action: RecoveryAction) {
  switch (action) {
    case "worktree":
      return "Worktree"
    case "closure":
      return "Closure"
    case "dependency":
      return "Dependency"
    case "checklist":
      return "Checklist"
    case "orphan":
      return "Orphan"
    default: {
      const never: never = action
      return never
    }
  }
}
