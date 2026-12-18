import { completionBlock } from "../policy/completion.ts"
import { mandatoryBlock } from "../policy/finish.ts"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import { axisCitationOk, reviewComplete, reviewSettled, type ReviewAxis } from "../policy/review.ts"
import { isFindings, loadTask, upsertTask, type Findings } from "../store/tasks.ts"

const taskId = { type: "string", description: renderTemplate("tools/task-id.md") } as const
const checked = (task: string) => {
  if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
  return task
}

export const findingsLine = (findings: Findings, citations?: string) =>
  `Findings: ${findings}${citations ? ` (${citations})` : ""}`

// Records confirmation of a reviewer or scout finding before escalate or repair.
export function findingsTool(cfg: Config, store: Store) {
  return {
    name: "task_findings",
    description: renderTemplate("tools/findings.md"),
    input: {
      type: "object",
      properties: {
        task: taskId,
        findingId: { type: "string", description: "Resolve one issue. Supply only task to list IDs." },
        findingIds: {
          type: "array",
          items: { type: "string" },
          description: "Resolve several issues in one call with the same resolution and reason. Use instead of findingId.",
        },
        severity: {
          type: "string",
          enum: ["mandatory", "advisory"],
          description: "Resolve every open finding of this severity in one call (for example all advisory as an exception with one reason). Use instead of findingId.",
        },
        resolution: { type: "string", enum: ["fixed", "exception"] },
        reason: { type: "string", description: "Required for an exception." },
        findings: {
          type: "string",
          enum: ["confirmed", "not-reproduced", "none"],
          description: renderTemplate("tools/findings-value.md"),
        },
        citations: {
          type: "string",
          description: renderTemplate("tools/findings-citations.md"),
        },
        axis: {
          type: "string",
          enum: ["standards", "spec"],
          description: renderTemplate("tools/findings-axis.md"),
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; findingId?: string; findingIds?: string[]; severity?: string; resolution?: string; reason?: string; findings: string; citations?: string; axis?: string }
      const task = checked(input.task)
      const { findingId, resolution } = input
      const batch = input.findingIds !== undefined || input.severity !== undefined
      if (findingId !== undefined || batch || resolution !== undefined || input.reason !== undefined) {
        if (findingId !== undefined && batch) throw new Error("Supply findingId, or findingIds/severity, not both.")
        if ((!findingId && !batch) || (resolution !== "fixed" && resolution !== "exception") || input.findings !== undefined)
          throw new Error("Supply findingId (or findingIds/severity) and resolution separately from aggregate findings.")
        if (input.findingIds !== undefined && (!Array.isArray(input.findingIds) || !input.findingIds.length || input.findingIds.some(id => typeof id !== "string" || !id.trim())))
          throw new Error("findingIds must be a non-empty list of finding ids.")
        if (input.severity !== undefined && input.severity !== "mandatory" && input.severity !== "advisory")
          throw new Error(`severity must be "mandatory" or "advisory", not "${input.severity}".`)
        const reason = input.reason?.trim()
        if (resolution === "exception" && !reason) throw new Error("An exception requires a reason.")
        const saved = await upsertTask(store, task, current => {
          if (current?.reviewStale) throw new Error("Repeat the stale review before task_findings.")
          if (!current) throw new Error(`No task record for ${task}.`)
          const known = current.reviewFindings ?? []
          const wanted = new Set<string>(findingId ? [findingId] : (input.findingIds ?? []).map(id => id.trim()))
          for (const id of wanted) if (!known.some(item => item.id === id)) throw new Error(`Unknown finding: ${id}`)
          if (input.severity) {
            const matching = known.filter(item => item.severity === input.severity && item.resolution === "open")
            if (!matching.length && !wanted.size) throw new Error(`No open ${input.severity} findings on ${task}.`)
            for (const item of matching) wanted.add(item.id)
          }
          const reviewFindings = known.map(item => wanted.has(item.id) ? { ...item, resolution, reason } as const : item)
          const finished = reviewComplete(current) && current.status === "in-review" && current.execution === "done" && !mandatoryBlock({ reviewFindings }) && !completionBlock(current, cfg.completionRequirements)
          return { reviewFindings, ...(finished ? { status: "done" as const } : {}) }
        })
        return { content: JSON.stringify(saved.reviewFindings) }
      }
      if (input.findings === undefined) return { content: JSON.stringify((await loadTask(store, task))?.reviewFindings ?? []) }
      if (!isFindings(input.findings) || input.findings === "pending")
        throw new Error(`Findings must be "confirmed", "not-reproduced" or "none", not "${input.findings}".`)
      const findings: Findings = input.findings
      const citations = input.citations?.trim()
      const axis = input.axis === "standards" || input.axis === "spec" ? (input.axis as ReviewAxis) : undefined
      if (input.axis && !axis) throw new Error(`axis must be "standards" or "spec", not "${input.axis}".`)
      if (findings === "confirmed" && !citations)
        throw new Error(`Confirmed findings need citations (file:line). Re-read the cited paths or run a cheap check, then call again.`)
      if (findings === "confirmed" && citations && !axisCitationOk(citations, axis))
        throw new Error(
          `Confirmed findings need a citation: file:line plus the standard name, or the AC sentence. Re-read the axis report, then call again.`,
        )
      const before = await loadTask(store, task)
      if (before?.reviewStale) throw new Error(`Stale review for ${task}. Implementation changed or cannot be checked. Repeat the stale review before task_findings.`)
      if (
        !reviewSettled(before) &&
        (before?.findings === "pending" || before?.reviewStandards || before?.reviewSpec)
      )
        throw new Error(
          `Review axes for ${task} are still open. Finish [review/standards] and [review/spec], then call task_findings.`,
        )
      const same = before?.findings === findings
      if (!same) await upsertTask(store, task, { findings })
      const next =
        findings === "confirmed"
          ? `Confirmed. You may [escalate] or send a repair [impl/*] for ${task}.`
          : findings === "not-reproduced"
            ? `Not reproduced. Do not escalate or repair from those findings.`
            : `No findings to repair. You may close the review path for ${task}.`
      const axisNote = axis ? ` Axis: ${axis}.` : ""
      return { content: `${findingsLine(findings, citations)}${axisNote}\n${next}\n${same ? "Already recorded" : "Recorded"}.${renderTemplate("stages/review.md")}` }
    },
  }
}
