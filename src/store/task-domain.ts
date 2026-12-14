import { mandatoryBlock } from "../policy/finish.ts"
import { transition } from "../policy/workflow.ts"
import { reviewComplete, reviewRequired } from "../policy/finish.ts"
import { completionStatus, interruption, openingStatus } from "../policy/task-lifecycle.ts"
import type { ModelMatch } from "../config/model-cert.ts"
import type { Findings, NamedSeam, PrStatus, Seams, Stakes, TaskFile, TaskStatus, TerminalState } from "./task-types.ts"

export * from "./task-types.ts"

const STATUSES: readonly TaskStatus[] = ["queued", "running", "blocked", "needs-decision", "in-review", "done"]
const STAKES: readonly Stakes[] = ["low", "high"]
const FINDINGS: readonly Findings[] = ["pending", "confirmed", "not-reproduced", "none"]
const MODEL_MATCHES: readonly ModelMatch[] = ["match", "mismatch", "unknown"]
const PR_STATUSES: readonly PrStatus[] = ["done", "blocked", "needs-decision"]
export const isStatus = (value: string): value is TaskStatus => (STATUSES as readonly string[]).includes(value)
export const isPrStatus = (value: string): value is PrStatus => (PR_STATUSES as readonly string[]).includes(value)
export const isStakes = (value: string): value is Stakes => (STAKES as readonly string[]).includes(value)
export const isFindings = (value: string): value is Findings => (FINDINGS as readonly string[]).includes(value)
export const isModelMatch = (value: string): value is ModelMatch => (MODEL_MATCHES as readonly string[]).includes(value)

export function seamsEmpty(seams: Seams | undefined): boolean {
  if (seams === undefined) return true
  if (typeof seams === "string") return seams.trim() === ""
  return seams.length === 0
}

export function formatSeams(seams: Seams | undefined): string | undefined {
  if (seamsEmpty(seams) || seams === undefined) return undefined
  if (typeof seams === "string") return seams.trim()
  return seams
    .map((seam) => {
      const bits = [seam.name]
      if (seam.catches) bits.push(`catches: ${seam.catches}`)
      if (seam.misses) bits.push(`misses: ${seam.misses}`)
      return bits.join("; ")
    })
    .join(" | ")
}

export function namedSeam(raw: unknown): NamedSeam | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const item = raw as { name?: unknown; catches?: unknown; misses?: unknown }
  const name = String(item.name ?? "").trim()
  if (!name) return undefined
  return {
    name,
    catches: String(item.catches ?? "").trim(),
    misses: String(item.misses ?? "").trim(),
  }
}

export function parseSeamsInput(raw: unknown): Seams | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === "string") {
    const text = raw.trim()
    if (!text) return undefined
    if (/\r|\n/.test(text)) throw new Error("seams must be one line, or a list of { name, catches, misses }.")
    return text
  }
  if (!Array.isArray(raw)) {
    throw new Error("seams must be a short string, or a list of { name, catches, misses }.")
  }
  const seams = raw.map((item, index) => {
    const seam = namedSeam(item)
    if (!seam) throw new Error(`seams[${index}] needs a name.`)
    return seam
  })
  return seams.length ? seams : undefined
}

type Dependency = Pick<TaskFile, "task" | "briefSession" | "title"> & {
  state: TerminalState | "pending"
}

export const missingAdvice = "A legacy close may have no history. Verify the outcome before correcting the edge or restoring the record."

// Edges belong to a brief. Active IDs shadow earlier generations on that brief;
// history is newest first. Never infer completion from absence.
export function resolveDependencies(files: readonly TaskFile[], history: readonly (Pick<TaskFile, "task" | "briefSession" | "title"> & { terminal: TerminalState })[]) {
  const entries = new Map<string, Dependency>()
  const key = (id: string, brief = "") => `${brief}\0${id}`
  for (const file of files) {
    entries.set(key(file.task, file.briefSession), { ...file, state: file.status === "done" ? "completed" : "pending" })
  }
  for (const record of history) {
    const k = key(record.task, record.briefSession)
    if (!entries.has(k)) entries.set(k, { ...record, state: record.terminal })
  }
  function get(id: string, brief?: string) {
    return entries.get(key(id, brief))
  }
  function describe(file?: TaskFile) {
    return (file?.blockedBy ?? []).map(id => ({ id, state: get(id, file?.briefSession)?.state ?? "missing" }))
  }
  function ready(file?: TaskFile) {
    return describe(file).every(edge => edge.state === "completed")
  }
  return { get, describe, ready, entries: entries.values(),
    readyIds: () => files.filter(file => file.status !== "done" && ready(file)).map(file => file.task) }
}

/** True when `task` blocked by `blockedBy` can reach itself through existing edges. */
export function blockedByCycle(task: string, blockedBy: readonly string[], files: readonly TaskFile[]) {
  const graph = new Map<string, readonly string[]>()
  for (const file of files) graph.set(file.task, file.blockedBy ?? [])
  graph.set(task, blockedBy)
  const seen = new Set<string>()
  const stack = new Set<string>()
  const visit = (id: string): boolean => {
    if (stack.has(id)) return true
    if (seen.has(id)) return false
    seen.add(id)
    stack.add(id)
    for (const next of graph.get(id) ?? []) {
      if (visit(next)) return true
    }
    stack.delete(id)
    return false
  }
  return visit(task)
}

export function refusalFor(files: readonly TaskFile[], file: TaskFile, deps: ReturnType<typeof resolveDependencies>) {
  const task = file.task
  const byId = new Map(files.map((item) => [item.task, item]))
  const open = deps.describe(file).filter(edge => edge.state !== "completed")
  if (!open.length) return undefined
  const ready = deps.readyIds().filter((id) => {
    const other = byId.get(id)
    if (!file.briefSession) return !other?.briefSession
    return other?.briefSession === file.briefSession
  })
  const readyText = ready.length ? ready.join(", ") : "none"
  const reasons = open.map(({ id, state }) => state === "pending" ? id : `${id} (${state})`)
  const advice = open.some(edge => edge.state === "missing") ? ` ${missingAdvice}` : ""
  return `${task} is waiting on ${reasons.join(", ")}. Ready: ${readyText}. Start only a ready task.${advice}`
}

export function checklistFieldsChanged(before: TaskFile | undefined, next: TaskFile) {
  if (!next.briefSession) return false
  if (!before) return true
  return (
    before.title !== next.title ||
    before.status !== next.status ||
    before.doneWhen !== next.doneWhen ||
    before.ac !== next.ac ||
    (before.blockedBy ?? []).join("\0") !== (next.blockedBy ?? []).join("\0") ||
    formatSeams(before.seams) !== formatSeams(next.seams) ||
    before.briefSession !== next.briefSession
  )
}

export type TaskPatch = Partial<Omit<TaskFile, "task" | "updated">>

export function applyTaskPatch(task: string, existing: TaskFile | undefined, patch: TaskPatch): TaskFile {
  const before: TaskFile = existing ?? { task, status: openingStatus, updated: "", body: `# ${task}\n` }
  const result = transition(before, { type: "patch", patch }, {})
  return { ...result.state, task, updated: new Date().toISOString() }
}

export type GitFacts = {
  task: string
  repo: string
  worktree: string
  branch: string
  exists: boolean
  dirty: boolean
  ahead: number
  behind: number
  base: string
  lastCommitAgeHours: number | undefined
  head: string | undefined
}

export function isPrLabel(label: string | undefined) {
  return label === "pr"
}

export function reportClaim(text: string) {
  let claimed: string | undefined
  let fence: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined
      continue
    }
    if (marker) {
      fence = marker[1]
      continue
    }
    const match = /^ {0,3}status\s*:\s*(done|blocked|needs-decision)\s*$/i.exec(line)
    if (match) claimed = match[1]?.toLowerCase()
  }
  return claimed
}

// Status when a child finishes. `reviewNow` is a review that just finished in the task's worktree.
export function statusAfterRun(
  current: TaskFile | undefined,
  claimed: string | undefined,
  label: string,
  reviewNow: boolean,
  _requireReview = false, // Compatibility only: finish policy owns the requirement.
): TaskStatus {
  const task = current ?? { task: "", status: openingStatus, updated: "", body: "" }
  return transition(task, { type: "run-finished", claimed, label, reviewNow }, {}).state.status
}

export function statusFromReport(facts: GitFacts, report: string, current?: TaskFile, _requireReview = false): TaskStatus {
  if (!facts.exists) return "queued"
  const claimed = reportClaim(report)
  if (isPrLabel(current?.label) && (current?.status === "done" || current?.status === "in-review")) return current.status
  const reviewed = reviewComplete(current) && !mandatoryBlock(current)
  const paused = interruption(claimed, reviewed)
  if (paused) return paused
  // A task is not done until its review has finished. That fact is on the task, not in a log.
  if (claimed === "done" && !facts.dirty) return completionStatus(reviewRequired(current) && !reviewed)
  if (current?.status === "in-review") return "in-review"
  if (facts.dirty || facts.ahead > 0 || current?.status === "running") return "running"
  return current?.status === "done" ? "done" : "queued"
}

export function statusLine(
  facts: GitFacts,
  status: TaskStatus,
  title?: string,
  agent?: string,
  model?: { display?: string; match?: ModelMatch },
) {
  const age = facts.lastCommitAgeHours === undefined ? "no commits" : `${facts.lastCommitAgeHours}h ago`
  const tree = facts.exists ? facts.worktree : "(missing)"
  const label = title?.trim() && title.trim() !== facts.task ? title.trim() : "-"
  const who = agent?.trim() || "-"
  const modelText = model?.display?.trim() || "-"
  const matchText = model?.match || "-"
  return `${facts.task}\t${label}\t${status}\t${who}\t${modelText}\t${matchText}\t${facts.repo}\t${facts.branch}\t${facts.dirty ? "dirty" : "clean"}\tahead=${facts.ahead}\tbehind=${facts.behind}\t${age}\t${tree}`
}

/** Prefer resolved/actual for display; fall back to the requested route model. */
export function displayModel(file: Pick<TaskFile, "model" | "modelActual" | "modelResolved" | "modelMatch"> | undefined) {
  if (!file) return undefined
  return file.modelResolved || file.modelActual || file.model
}
