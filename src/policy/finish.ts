import type { TaskFile } from "../store/task-types.ts"

// Review is required on every task before close or task_pr.
export function reviewRequired(_task?: Pick<TaskFile, "complexity">) {
  return true
}

// A passing verify is required on every task before close or task_pr.
export function finishVerifyRequired(_task?: TaskFile) {
  return true
}

export const REVIEW_AXES = ["standards", "spec"] as const
export type ReviewAxis = (typeof REVIEW_AXES)[number]
type Review = Pick<TaskFile, "review" | "reviewStandards" | "reviewSpec">

export function mandatoryBlock(task?: Pick<TaskFile, "reviewFindings">) {
  const ids = task?.reviewFindings?.filter(item => item.severity !== "advisory" &&
    item.resolution !== "fixed" && !(item.resolution === "exception" && item.reason?.trim())).map(item => item.id)
  return ids?.length ? `Resolve mandatory findings ${ids.join(", ")} with task_findings.` : undefined
}

export function approved(value: Review["reviewSpec"]) {
  return value === "finished" || value === "passed"
}

export function reviewComplete(task?: Review) {
  if (!task) return false
  const values = [task.reviewStandards, task.reviewSpec]
  return values.every(approved) || (task.review === "finished" && values.every(value => !value || value === "finished"))
}

// Requested changes are ready for investigation, never for delivery.
export function reviewSettled(task?: Review) {
  return reviewComplete(task) || [task?.reviewStandards, task?.reviewSpec].every(value => approved(value) || value === "changes-requested")
}

export function pendingAxes(task?: Review) {
  if (reviewComplete(task)) return [] as ReviewAxis[]
  return REVIEW_AXES.filter(axis => !approved(axis === "standards" ? task?.reviewStandards : task?.reviewSpec))
}
