import { terminalStates, type TaskFile, type TaskStatus, type TerminalState } from "../store/task-types.ts"

type Dimensions = Pick<TaskFile, "execution" | "assurance" | "intervention">

export function dimensions(file: Dimensions & { status: TaskStatus; review?: TaskFile["review"] }) {
  const { status } = file
  return {
    execution: file.execution ?? (status === "running" || status === "done" || status === "queued" ? status : "queued"),
    assurance: file.assurance ?? (status === "in-review" ? status : file.review ?? "idle"),
    intervention: file.intervention ?? (status === "blocked" || status === "needs-decision" ? status : "none"),
  } satisfies Required<Dimensions>
}

export function displayStatus(state: Required<Dimensions>): TaskStatus {
  if (state.intervention !== "none") return state.intervention
  return state.assurance === "in-review" ? "in-review" : state.execution
}

export const openingStatus = "queued" satisfies TaskStatus

// Omit status on PR delegation so a concurrent task update is preserved.
export function delegationPatch(pr: boolean, review: boolean): { status?: TaskStatus } {
  return pr ? {} : { status: review ? "in-review" : "running" }
}

export function interruption(claim: string | undefined, reviewed: boolean): TaskStatus | undefined {
  if (claim === "blocked") return "blocked"
  if (claim === "needs-decision" && !reviewed) return "needs-decision"
}

export function completionStatus(reviewPending: boolean): TaskStatus {
  return reviewPending ? "in-review" : "done"
}

// Status eligibility only. Review, findings, verification and safety gates still apply.
export function canLeaveActiveTasks(status: TaskStatus, force: boolean) {
  return force || status === "done"
}

export function closureOutcome(force: boolean, requested?: TerminalState): TerminalState {
  const terminal = requested ?? (force ? "abandoned" : "completed")
  if (!terminalStates.includes(terminal) || (force && terminal === "completed"))
    throw new Error("Use completed without force, or cancelled, abandoned or superseded.")
  return terminal
}
