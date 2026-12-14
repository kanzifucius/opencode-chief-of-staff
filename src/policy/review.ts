import { access } from "node:fs/promises"
import path from "node:path"
import { git } from "../store/paths.ts"
import type { TaskFile } from "../store/tasks.ts"

export const REVIEW_AXES = ["standards", "spec"] as const
export type ReviewAxis = (typeof REVIEW_AXES)[number]

export const REVIEW_SMELLS = [
  "Mysterious Name: a name that does not say what it does or holds.",
  "Duplicated Code: the same logic shape in more than one hunk or file.",
  "Feature Envy: a method that uses another object's data more than its own.",
  "Data Clumps: the same few fields or parameters travel together.",
  "Primitive Obsession: a primitive standing in for a domain concept.",
  "Repeated Switches: the same switch or if-cascade on the same type.",
  "Shotgun Surgery: one change forces scattered edits across many files.",
  "Divergent Change: one file is edited for several unrelated reasons.",
  "Speculative Generality: abstraction added for needs the task does not have.",
  "Message Chains: long navigation the caller should not depend on.",
  "Middle Man: a function that mostly delegates onward.",
  "Refused Bequest: an implementer that ignores most of what it inherits.",
] as const

const STANDARD_NAMES = [
  "CODING_STANDARDS.md",
  "CONTRIBUTING.md",
  "AGENTS.md",
  "STANDARDS.md",
  "docs/CODING_STANDARDS.md",
  "docs/standards.md",
]

export function reviewAxisOf(label: string | undefined): ReviewAxis | undefined {
  if (label === "review/standards") return "standards"
  if (label === "review/spec") return "spec"
  return undefined
}

export function isReviewLabel(label: string | undefined) {
  return label === "review" || reviewAxisOf(label) !== undefined
}

export function axisReportName(task: string, axis: ReviewAxis) {
  return `${task}-${axis}.md`
}

export function reviewComplete(task: Pick<TaskFile, "review" | "reviewStandards" | "reviewSpec"> | undefined) {
  if (!task) return false
  if (task.review === "finished") return true
  return task.reviewStandards === "finished" && task.reviewSpec === "finished"
}

export function pendingAxes(task: Pick<TaskFile, "review" | "reviewStandards" | "reviewSpec"> | undefined) {
  if (reviewComplete(task)) return [] as ReviewAxis[]
  return REVIEW_AXES.filter((axis) => (axis === "standards" ? task?.reviewStandards : task?.reviewSpec) !== "finished")
}

export function axisCitationOk(citations: string, axis?: ReviewAxis) {
  const text = citations.trim()
  const fileLine = /(?:^|[\s`(])[\w./\\-]+:\d+\b/.test(text)
  const standard = /CODING_STANDARDS|CONTRIBUTING|AGENTS\.md|STANDARDS\.md|standard|smell/i.test(text)
  const acSentence = text.length >= 12 && !/^[\w./\\-]+:\d+$/.test(text)
  if (axis === "standards") return fileLine && standard
  if (axis === "spec") return fileLine || acSentence
  return (fileLine && standard) || acSentence
}

export async function standardsFiles(roots: readonly string[]) {
  const found: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    if (!root) continue
    for (const name of STANDARD_NAMES) {
      const file = path.join(root, name)
      if (seen.has(file)) continue
      const present = await access(file).then(() => true, () => false)
      if (!present) continue
      seen.add(file)
      found.push(file)
    }
  }
  return found
}

export async function assertFixedPoint(worktree: string | undefined, baseCommit: string | undefined) {
  const commit = baseCommit?.trim()
  if (!commit) {
    throw new Error(
      "No baseCommit is stored for this task. Call task_worktree so the review has a fixed point, then send the axis again.",
    )
  }
  if (!worktree) {
    throw new Error(`baseCommit ${commit} cannot be checked because this task has no worktree. Call task_worktree first.`)
  }
  const resolved = await git(worktree, "rev-parse", "--verify", `${commit}^{commit}`).catch(() => "")
  if (!resolved) {
    throw new Error(
      `Fixed point ${commit} does not resolve in ${worktree}. Call task_worktree again so the review starts from a real commit.`,
    )
  }
  return resolved
}

export function standardsPrompt(input: {
  files: readonly string[]
  baseCommit: string
  report: string
}) {
  const standards = input.files.length
    ? `Standards files: ${input.files.join(", ")}.`
    : "No repo standard was found. Use the smell list only, and say that no repo standard was found."
  return [
    `Review axis: Standards. Fixed point: ${input.baseCommit}. Diff that commit against HEAD, including untracked files.`,
    standards,
    "A documented repo standard wins over the smell list. Smells are judgement calls, never hard violations. Skip anything tooling already enforces.",
    `Smell list: ${REVIEW_SMELLS.join(" ")}`,
    "Report every documented-standard breach with the standard file and the rule, and every smell by name with the hunk quoted. Do not review whether the change matches the spec.",
    `Write ${input.report}. Do not write the spec report.`,
  ].join(" ")
}

export function specPrompt(input: {
  goal?: string
  scope?: string
  doneWhen?: string
  ac?: string
  seams?: string
  baseCommit: string
  report: string
}) {
  const lines = [
    `Review axis: Spec. Fixed point: ${input.baseCommit}. Diff that commit against HEAD, including untracked files.`,
    input.goal ? `Goal: ${input.goal}` : undefined,
    input.scope ? `Scope: ${input.scope}` : undefined,
    input.doneWhen ? `Done when: ${input.doneWhen}` : undefined,
    input.ac ? `AC: ${input.ac}` : undefined,
    input.seams ? `Seams: ${input.seams}` : undefined,
    "Report requirements that are missing or partial, behaviour the task did not ask for, and requirements that look implemented but wrong. Quote the spec line or the AC sentence for each finding. Do not review coding standards.",
    `Write ${input.report}. Do not write the standards report.`,
  ]
  return lines.filter(Boolean).join(" ")
}

export function lastAssistantText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i]
    if (!row || typeof row !== "object") continue
    const record = row as Record<string, unknown>
    const info = record.info && typeof record.info === "object" ? (record.info as Record<string, unknown>) : record
    const role = typeof info.role === "string" ? info.role : typeof info.type === "string" ? info.type : undefined
    if (role && role !== "assistant") continue
    const text = textOf(record.parts) || textOf(record.content) || textOf(info.content)
    if (text) return text
  }
  return undefined
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim()
  if (!Array.isArray(value)) return undefined
  const parts = value
    .map((part) => {
      if (typeof part === "string") return part
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string")
        return (part as { text: string }).text
      return ""
    })
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length ? parts.join("\n") : undefined
}
