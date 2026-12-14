import type { TaskStatus } from "../store/tasks.ts"

// Statuses that mean the bound session still has open work for this plugin.
export const OPEN_FOR_CONTINUATION = new Set<TaskStatus>(["running", "in-review"])

export type IdleBackground = {
  readonly kind: string
  readonly sessionID: string
}

export type ContinuationDecision =
  | { action: "skip"; reason: string }
  | { action: "steer"; attempt: number; text: string }
  | { action: "exhaust"; status: "needs-decision"; reason: string; text: string }

// A review waiting on a fresh [review] child is not open work for an impl session.
export function openForContinuation(status: TaskStatus | undefined, label: string | undefined): boolean {
  if (!status || !OPEN_FOR_CONTINUATION.has(status)) return false
  if (status === "in-review") return label === "review" || Boolean(label?.startsWith("review/"))
  return true
}

// Background owned by the idle session itself (not a descendant) means wait, don't steer.
export function waitingOnOwnBackground(
  sessionID: string,
  background: readonly IdleBackground[] | undefined,
): boolean {
  return (background ?? []).some((item) => item.sessionID === sessionID)
}

export function steerText(task: string, status: TaskStatus, attempt: number, max: number): string {
  return (
    `Chief of staff: ${task} is still ${status}. ` +
    `Finish the next gated step for Done when, or mark needs-decision or blocked with a reason. ` +
    `(steer ${attempt}/${max})`
  )
}

export function exhaustReason(task: string, status: TaskStatus, max: number): string {
  return (
    `continuation enforcer stopped after ${max} steer${max === 1 ? "" : "s"} ` +
    `while still ${status}`
  )
}

export function exhaustText(task: string, status: TaskStatus, max: number): string {
  const reason = exhaustReason(task, status, max)
  return `Chief of staff: stopped continuing ${task}. Marked needs-decision: ${reason}.`
}

export function exhaustReport(task: string, status: TaskStatus, max: number): string {
  return `status: needs-decision\nReason: ${exhaustReason(task, status, max)}.\n`
}

// Pure decision for one idle. `steersSoFar` is how many steers this session already received.
export function decideContinuation(input: {
  enabled: boolean
  homeWatching: boolean
  status: TaskStatus | undefined
  label: string | undefined
  task: string
  steersSoFar: number
  maxRetries: number
  background?: readonly IdleBackground[]
  sessionID: string
}): ContinuationDecision {
  if (!input.enabled) return { action: "skip", reason: "disabled" }
  if (input.homeWatching) return { action: "skip", reason: "home-watching" }
  if (waitingOnOwnBackground(input.sessionID, input.background))
    return { action: "skip", reason: "background" }
  if (!openForContinuation(input.status, input.label))
    return { action: "skip", reason: "terminal-or-waiting" }

  const status = input.status!
  const max = Math.max(0, Math.floor(input.maxRetries))
  if (input.steersSoFar >= max) {
    return {
      action: "exhaust",
      status: "needs-decision",
      reason: exhaustReason(input.task, status, max),
      text: exhaustText(input.task, status, max),
    }
  }

  const attempt = input.steersSoFar + 1
  return {
    action: "steer",
    attempt,
    text: steerText(input.task, status, attempt, max),
  }
}
