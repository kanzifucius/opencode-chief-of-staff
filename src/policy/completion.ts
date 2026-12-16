import type { Job } from "../application/delegate.ts"
import type { TaskFile } from "../store/task-types.ts"
import { missingEvidence, type Check } from "./evidence.ts"
import { reviewAxisOf } from "./review.ts"

type Category = "implementation" | "bug" | "research" | "documentation" | "design" | "review"
export type Requirements = Partial<Record<Category, Partial<Record<"low" | "high", Pick<Check, "kind" | "name">[]>>>>
type Snapshot = { label: string; runId: NonNullable<Job["runId"]>; result: { checks?: Check[] } }
export type CompletionRuns = Partial<Record<"work" | "research" | "documentation" | "design" | "review" | "standards" | "spec", Snapshot>>

function category(label: string, bug: boolean): Category | undefined {
  switch (label.split("/")[0]) {
    case "impl": case "escalate": return bug ? "bug" : "implementation"
    case "lookup": case "research": return "research"
    case "docs": case "documentation": return "documentation"
    case "design": return "design"
    case "review": return "review"
  }
}

export function recordCompletion(previous: CompletionRuns | undefined, { label, runId }: Job, checks?: Check[]): CompletionRuns | undefined {
  const kind = category(label, false)
  if (!runId || !kind) return previous
  const snapshot = { label, runId, result: { checks } }
  if (kind !== "review") {
    const slot = kind === "implementation" || kind === "bug" ? "work" : kind
    return { ...previous, [slot]: snapshot, review: undefined, standards: undefined, spec: undefined }
  }
  const axis = reviewAxisOf(label)
  return axis ? { ...previous, review: undefined, [axis]: snapshot } : { ...previous, standards: undefined, spec: undefined, review: snapshot }
}

type CompletionTask = Pick<TaskFile, "task" | "ac" | "kind" | "completionRuns">

export function parseCriteria(ac = "") {
  const names = new Map<string, string>()
  if (!ac.startsWith("@criteria:")) return { names }
  for (const part of ac.slice("@criteria:".length).split("|")) {
    const name = part.trim()
    const id = /^([A-Za-z][\w-]*):\s*\S/.exec(name)?.[1]
    if (!id || names.has(id) || /[\r\n]/.test(ac)) return { error: "Invalid @criteria: use unique IDs on one line, e.g. @criteria: A: saves | B: loads." }
    names.set(id, name)
  }
  return { names }
}

export function acceptanceBlock(task: CompletionTask) {
  const { names, error } = parseCriteria(task.ac?.trim())
  if (!names) return error
  const pending: string[] = []
  const run = task.completionRuns?.spec ?? task.completionRuns?.review
  for (const [id, name] of names) {
    if (!run || missingEvidence({ ...run, task: task.task }, [{ kind: "criterion", name, source: "reported" }]).length) pending.push(id)
  }
  if (pending.length) return `Pending criteria: ${pending.join(", ")}. Send [review/spec] or [review] to verify and submit passing criterion checks named 'ID: text'.`
}

export function completionBlock(task: CompletionTask, rules: Requirements = {}) {
  const failures: string[] = []
  const pending = acceptanceBlock(task)
  if (pending) failures.push(pending)
  for (const run of Object.values(task.completionRuns ?? {})) {
    if (!run) continue
    const kind = category(run.label, task.kind === "bug")
    if (!kind) continue
    const policy = rules[kind]
    // Stakes are gone: a policy's low and high checks both apply to every task.
    const required = [...(policy?.low ?? []), ...(policy?.high ?? [])]
    const missing = missingEvidence({ ...run, task: task.task }, required.map(check => ({ ...check, source: "reported" })))
    if (missing.length) failures.push(`${missing.join(" ")} Repeat [${run.label}] and include passing checks in task_submit.`)
  }
  return failures.join(" ") || undefined
}
