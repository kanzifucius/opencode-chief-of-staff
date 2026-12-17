import type { Rule } from "./prompts.ts"

export type PermissionRule = Rule

export type PermissionEvaluation = {
  sessionID: string
  action: string
  effect: "allow" | "ask" | "deny"
  message?: string
  resources?: readonly string[]
  metadata?: Record<string, unknown>
}

// Host surface used for lockdown. Missing methods are treated as unsupported APIs.
export type LockHost = {
  session?: {
    update?: (input: { sessionID: string; permissions: PermissionRule[] }) => Promise<unknown>
  }
  permission?: {
    hook?: (name: "evaluate", cb: (event: PermissionEvaluation) => void | Promise<void>) => Promise<unknown>
  }
}

const norm = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "")

// Session rules after a successful worktree move. Last match wins: deny the home checkout
// (and the sub-repo clone when it is distinct), then allow the worktree so absolute paths
// under both still edit inside the bound tree.
// An axis reviewer passes `report`. The worktree stays denied, and only that file is allowed.
export function worktreeLockRules(input: {
  home: string
  worktree: string
  clone?: string
  report?: string
  // One extra file a delegate may write inside a denied tree (the pr-creator's own report).
  extraWritablePath?: string
}): PermissionRule[] {
  const home = norm(input.home)
  const worktree = norm(input.worktree)
  const rules: PermissionRule[] = []
  if (home && home !== worktree) {
    rules.push({ action: "edit", resource: `${home}/**`, effect: "deny" })
    rules.push({ action: "edit", resource: home, effect: "deny" })
  }
  const clone = input.clone ? norm(input.clone) : undefined
  if (clone && clone !== worktree && clone !== home) {
    rules.push({ action: "edit", resource: `${clone}/**`, effect: "deny" })
    rules.push({ action: "edit", resource: clone, effect: "deny" })
  }
  const report = input.report ? norm(input.report) : ""
  if (report) {
    rules.push({ action: "edit", resource: `${worktree}/**`, effect: "deny" })
    rules.push({ action: "edit", resource: worktree, effect: "deny" })
    rules.push({ action: "edit", resource: report, effect: "allow" })
    return rules
  }
  rules.push({ action: "edit", resource: `${worktree}/**`, effect: "allow" })
  rules.push({ action: "edit", resource: worktree, effect: "allow" })
  const extra = input.extraWritablePath ? norm(input.extraWritablePath) : ""
  if (extra) rules.push({ action: "edit", resource: extra, effect: "allow" })
  return rules
}

export function samePath(left: string, right: string) {
  const a = norm(left)
  const b = norm(right)
  return a.length > 0 && a === b
}

// Replace the session's permission rules so edits outside the worktree are denied.
// An axis reviewer passes `report`, so the replacement allows that file and denies the worktree.
// Fails soft when session.update is missing or rejects.
export async function applyWorktreeLock(
  host: LockHost,
  input: { sessionID: string; home: string; worktree: string; clone?: string; report?: string; extraWritablePath?: string },
): Promise<"locked" | "missing" | "skipped"> {
  const update = host.session?.update
  if (typeof update !== "function") return "missing"
  try {
    await update({
      sessionID: input.sessionID,
      permissions: worktreeLockRules(input),
    })
    return "locked"
  } catch (error) {
    console.warn(
      `opencode-chief-of-staff: could not lock session permissions to the worktree (${error instanceof Error ? error.message : String(error)}).`,
    )
    return "skipped"
  }
}

// The question tool asserts `question` before it shows a form. An unmatched action is ask,
// and a chief file from an older init has no allow, so the prompt never reaches the form.
// A configured deny is not seen here: the host does not invoke the hook for deny.
export function allowQuestion(event: PermissionEvaluation) {
  if (event.action !== "question") return
  if (event.effect !== "ask") return
  event.effect = "allow"
}

// The axis report is the one edit a reviewer is supposed to make. An ask would stop that
// write. Configured deny stays final (hook not invoked).
export function allowReviewerReport(event: PermissionEvaluation, report: string | undefined) {
  if (!report || event.action !== "edit" || event.effect === "deny") return
  const resources = event.resources ?? []
  if (!resources.length || !resources.every((resource) => samePath(resource, report))) return
  event.effect = "allow"
  event.message = undefined
}

// Register permission.hook("evaluate") when the host supports it. Fails soft otherwise.
// Workers run with the normal shell and edit rules; this hook only lets reviewers write their report and agents ask questions.
export async function installPermissionHook(
  host: LockHost,
  reportOf: (sessionID: string) => string | undefined | Promise<string | undefined>,
): Promise<"installed" | "missing" | "skipped"> {
  const hook = host.permission?.hook
  if (typeof hook !== "function") return "missing"
  try {
    await hook("evaluate", async (event) => {
      allowQuestion(event)
      try {
        allowReviewerReport(event, await reportOf(event.sessionID))
      } catch (error) {
        console.warn(
          `opencode-chief-of-staff: reviewer report permission check failed (${error instanceof Error ? error.message : String(error)}).`,
        )
      }
    })
    return "installed"
  } catch (error) {
    console.warn(
      `opencode-chief-of-staff: could not install the permission hook (${error instanceof Error ? error.message : String(error)}).`,
    )
    return "skipped"
  }
}

// Same question allow when worktrees are off, so there is still one evaluate hook.
export async function installQuestionHook(host: LockHost): Promise<"installed" | "missing" | "skipped"> {
  const hook = host.permission?.hook
  if (typeof hook !== "function") return "missing"
  try {
    await hook("evaluate", (event) => {
      allowQuestion(event)
    })
    return "installed"
  } catch (error) {
    console.warn(
      `opencode-chief-of-staff: could not allow the question action (${error instanceof Error ? error.message : String(error)}).`,
    )
    return "skipped"
  }
}
