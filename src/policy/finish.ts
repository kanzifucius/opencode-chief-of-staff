import type { TaskFile } from "../store/task-types.ts"

export const REVIEW_AXES = ["standards", "spec"] as const
export type ReviewAxis = (typeof REVIEW_AXES)[number]
type Review = Pick<TaskFile, "review" | "reviewStandards" | "reviewSpec" | "reviewSkipped">

const unresolved = (item: NonNullable<TaskFile["reviewFindings"]>[number]) =>
  item.resolution !== "fixed" && !(item.resolution === "exception" && item.reason?.trim())

/** One line per open finding: id, axis and the exact task_findings call that clears it. */
export function openFindingLines(task?: Pick<TaskFile, "reviewFindings"> & { task?: string }) {
  const id = task?.task ?? "<task>"
  const open = task?.reviewFindings?.filter(unresolved) ?? []
  if (!open.length) return [] as string[]
  const lines = open.map(item => {
    const call = JSON.stringify({ task: id, findingId: item.id, resolution: "fixed" })
    return `${item.id} [${item.axis ?? item.category}, ${item.severity}] ${item.location}: task_findings ${call} (or resolution "exception" with a reason)`
  })
  if (open.length > 1) {
    const ids = open.map(item => item.id)
    lines.push(`All at once: task_findings ${JSON.stringify({ task: id, findingIds: ids, resolution: "fixed" })}`)
  }
  return lines
}

export function mandatoryBlock(task?: Pick<TaskFile, "reviewFindings"> & { task?: string }) {
  const ids = task?.reviewFindings?.filter(item => item.severity !== "advisory" && unresolved(item)).map(item => item.id)
  if (!ids?.length) return undefined
  const detail = openFindingLines(task).join(" | ")
  return `Resolve mandatory findings ${ids.join(", ")} with task_findings. Open: ${detail}`
}

export function approved(value: Review["reviewSpec"]) {
  return value === "finished" || value === "passed"
}

export function reviewComplete(task?: Review) {
  if (!task) return false
  if (task.reviewSkipped?.trim()) return true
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
