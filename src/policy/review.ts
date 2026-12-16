import { access } from "node:fs/promises"
import path from "node:path"
import { git } from "../store/paths.ts"
import type { RunResult } from "../store/runs.ts"
import type { ReviewVerdict } from "../store/task-types.ts"
import { renderTemplate } from "../templates.ts"

import type { ReviewAxis } from "./finish.ts"
export { REVIEW_AXES, pendingAxes, type ReviewAxis } from "./finish.ts"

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

export { reviewComplete, reviewSettled } from "./finish.ts"


// Plain issues predate the optional severity | category | location | description format.
export function collectFindings(source: string, category: string, issues: string[]) {
  return issues.map((issue, index): import("../store/task-types.ts").ReviewFinding => {
    const fields = /^(mandatory|advisory)\s*\|([^|]+)\|([^|]+)\|(.+)$/.exec(issue)
    const structured = fields && fields.every(value => value.trim()) ? fields : undefined
    return {
      id: `${source}:${index + 1}`,
      severity: structured?.[1] === "advisory" ? "advisory" : "mandatory",
      category: structured?.[2].trim() ?? category,
      location: structured?.[3].trim() ?? issue.match(/[\w./-]+:\d+/)?.[0] ?? "unspecified",
      description: structured?.[4].trim() ?? issue,
      resolution: "open",
    }
  })
}

/** True when a submit issue is advisory-only (optional). Plain issues stay mandatory. */
export function issueIsAdvisory(issue: string) {
  return /^advisory\s*\|/.test(issue.trim())
}

export function axisVerdict(axis: ReviewAxis, result?: RunResult, output?: string): ReviewVerdict {
  if (result) {
    if (result.status === "blocked") return "failed"
    // Mandatory issues request changes. Advisory-only notes do not block pass/close/PR.
    if (result.issues.some((issue) => !issueIsAdvisory(issue))) return "changes-requested"
    return result.status === "done" ? "passed" : "inconclusive"
  }
  const decisions = [...(output ?? "").matchAll(/^(verdict|standards|spec):[ \t]*(.*)$/gim)]
  if (decisions.length !== 1) return "inconclusive"
  const [, key, value] = decisions[0]
  if (!["verdict", axis].includes(key.toLowerCase())) return "inconclusive"
  // Legacy axis-prefixed recommendations can include a sentence after the decision.
  const decision = key.toLowerCase() === "verdict" ? value : value.split(".", 1)[0]
  switch (decision.trim().toLowerCase().replace(/\.$/, "")) {
    case "approve": case "passed": return "passed"
    case "failed": return "failed"
    case "changes-requested": case "changes requested": return "changes-requested"
    default: return "inconclusive"
  }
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
    ? renderTemplate("prompts/review/standards-files.md", { files: input.files.join(", ") })
    : renderTemplate("prompts/review/standards-none.md")
  return renderTemplate("prompts/review/standards.md", {
    baseCommit: input.baseCommit,
    standards,
    smells: REVIEW_SMELLS.join(" "),
    report: input.report,
  })
}

export function specPrompt(input: {
  problem?: string
  solution?: string
  doneWhen?: string
  ac?: string
  seams?: string
  baseCommit: string
  report: string
}) {
  const lines = [
    renderTemplate("prompts/review/spec.md", { baseCommit: input.baseCommit }),
    input.problem ? renderTemplate("prompts/review/spec-problem.md", { problem: input.problem }) : undefined,
    input.solution ? renderTemplate("prompts/review/spec-solution.md", { solution: input.solution }) : undefined,
    input.doneWhen ? renderTemplate("prompts/review/spec-done.md", { doneWhen: input.doneWhen }) : undefined,
    input.ac ? renderTemplate("prompts/review/spec-ac.md", { ac: input.ac }) : undefined,
    input.seams ? renderTemplate("prompts/review/spec-seams.md", { seams: input.seams }) : undefined,
    renderTemplate("prompts/review/spec-report.md", { report: input.report }),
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
    if (role !== "assistant") return undefined
    const text = textOf(record.parts) || textOf(record.content) || textOf(info.content)
    return text
  }
  return undefined
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim()
  if (!Array.isArray(value)) return undefined
  const parts = value
    .map((part) => {
      if (typeof part === "string") return part
      if (part && typeof part === "object" && (!("type" in part) || part.type === "text") && typeof (part as { text?: unknown }).text === "string")
        return (part as { text: string }).text
      return ""
    })
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length ? parts.join("\n") : undefined
}
