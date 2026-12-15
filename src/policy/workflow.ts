import { mandatoryBlock } from "../policy/finish.ts"
import type { TaskFile, TerminalState } from "../store/task-types.ts"
import type { TaskPatch } from "../store/task-domain.ts"
import { finishVerifyRequired, pendingAxes, reviewComplete, reviewRequired } from "./finish.ts"
import { canLeaveActiveTasks, closureOutcome, completionStatus, dimensions, displayStatus, interruption } from "./task-lifecycle.ts"

function project(before: TaskFile, patch: TaskPatch): TaskFile {
  const title = patch.title ?? before.title
  let body = patch.body ?? before.body
  if (title && !/^#\s+/m.test(body)) body = `# ${title}\n\n${body}`
  else if (title) body = body.replace(/^#\s+.+$/m, `# ${title}`)
  const state = dimensions(before)
  const status = patch.status
  if (status === "blocked" || status === "needs-decision") state.intervention = status
  else if (status) {
    state.intervention = "none"
    if (status === "in-review") state.assurance = status
    else {
      state.execution = status
      state.assurance = "idle"
    }
  }
  const next = { ...before, ...patch }
  if (status === "queued" || status === "running" || status === "done" || (!status && "review" in patch)) {
    state.assurance = next.review ?? "idle"
  }
  state.execution = patch.execution ?? state.execution
  state.assurance = patch.assurance ?? state.assurance
  state.intervention = patch.intervention ?? state.intervention
  return { ...next, ...state, title, body, status: displayStatus(state) }
}

type Patch = { type: "patch"; patch: TaskPatch }
type Run = { type: "run-finished"; claimed?: string; label: string; reviewNow: boolean }

function runStatus(current: TaskFile, { label, claimed, reviewNow }: Run): TaskFile["status"] {
  const reviewed = (reviewNow || reviewComplete(current)) && !mandatoryBlock(current)
  const paused = interruption(claimed, reviewed)
  if (paused) return paused
  if (claimed === "done") return completionStatus(reviewRequired(current) && !reviewed)
  if (label === "review" || label.startsWith("review/") || current?.status === "in-review") return "in-review"
  return "running"
}

type Close = { type: "close"; force: boolean; terminal?: TerminalState }
type Policy = { reviewAxes?: boolean }
type Result = { state: TaskFile; reasons: string[] }
type Accepted<E> = Result & { ok: true; effects: [E] }
type Refused = Result & { ok: false; refusal: string; effects: [] }
type Save = Accepted<{ type: "persist" }>
type Unchanged = Result & { ok: true; effects: [] }
type Archive = Accepted<{ type: "close"; terminal: TerminalState }>

// Effects describe intent only. The caller owns timestamps, safety checks and I/O.
export function transition(task: TaskFile, event: Patch, policy: Policy): Save
export function transition(task: TaskFile, event: Run, policy: Policy): Save | Unchanged
export function transition(task: TaskFile, event: Close, policy: Policy): Archive | Refused
export function transition(task: TaskFile, event: Patch | Run | Close, policy: Policy): Save | Unchanged | Archive | Refused {
  if (event.type === "run-finished") {
    if (event.label === "pr") return { ok: true, state: task, effects: [], reasons: ["PR delivery preserves execution status."] }
    const status = runStatus(task, event)
    const state = project(task, { status })
    return { ok: true, state, effects: [{ type: "persist" }],
      reasons: [event.claimed === "done" && status === "in-review" ? "Required review is unfinished." : `${event.label} reported ${event.claimed ?? "no status"}; status: ${status}`] }
  }
  if (event.type === "patch") {
    const state = project(task, event.patch)
    const changes = Object.keys(event.patch).join(", ") || "task record"
    return { ok: true, state, effects: [{ type: "persist" }], reasons: [`Updated ${changes}: ${task.status} → ${state.status}`] }
  }
  const { force } = event
  const { reviewAxes } = policy
  const id = task.task
  const refuse = (refusal: string): Refused => ({ ok: false, state: task, effects: [], reasons: [refusal], refusal })
  let terminal: TerminalState
  try {
    terminal = closureOutcome(force, event.terminal)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return refuse(error.message)
  }
  // Cancelled, abandoned, and superseded closes skip finish gates. Completed still needs them.
  const finishing = terminal === "completed"
  if (finishing && task.reviewStale) {
    return refuse(`${id}: stale review. Implementation changed or cannot be checked. Repeat the stale review before task_close.`)
  }
  const block = mandatoryBlock(task)
  if (!canLeaveActiveTasks(task.status, force))
    return refuse(
      `${id} is ${task.status}, not done. Finish the work (or pass force to abandon), then call task_close. Close does not delete before the task is done.`,
    )
  if (finishing && reviewRequired(task) && !reviewComplete(task)) {
    const axes = reviewAxes ? pendingAxes(task) : []
    const send = reviewAxes
      ? axes.map((axis) => `[review/${axis}] ${id}`).join(" and ")
      : `[review] ${id}`
    return refuse(
      `${id} profile routing requires a finished review. Send ${send}, then call task_close. Close does not delete while review is open.${block ? ` ${block}` : ""}`,
    )
  }
  if (finishing && block) return refuse(block)
  if (finishing && task.findings === "pending")
    return refuse(
      `Findings for ${id} are still pending. Call task_findings with confirmed, not-reproduced, or none, then call task_close. Close does not delete while findings may still drive escalate or repair.`,
    )
  if (finishing && !force && finishVerifyRequired(task) && task.verify !== "pass")
    return refuse(
      `${id} needs a passing task_verify before close. Call task_verify ${id} (it must pass), then call task_close. Close does not delete on an unverified Done when.`,
    )
  return { ok: true, state: task, effects: [{ type: "close", terminal }],
    reasons: [force || !finishing ? `Forced closure: ${terminal}` : `Finish gates passed: ${terminal}`] }
}
