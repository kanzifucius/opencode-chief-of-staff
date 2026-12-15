import { completionBlock } from "../policy/completion.ts"
import { mandatoryBlock } from "../policy/finish.ts"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import { axisCitationOk, reviewComplete, reviewSettled, type ReviewAxis } from "../policy/review.ts"
import { isFindings, isStakes, loadTask, upsertTask, type Findings, type Stakes } from "../store/tasks.ts"

const taskId = { type: "string", description: renderTemplate("tools/task-id.md") } as const
const checked = (task: string) => {
  if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
  return task
}

export const stakesLine = (stakes: Stakes) => `Stakes: ${stakes}`

// Records whether a mistake would be high-consequence (production, auth, payments, secrets, schema, irreversible).
export function stakesTool(cfg: Config, store: Store) {
  return {
    name: "task_stakes",
    description: renderTemplate("tools/stakes.md"),
    input: {
      type: "object",
      properties: {
        task: taskId,
        stakes: { type: "string", enum: ["low", "high"], description: renderTemplate("tools/stakes-value.md") },
      },
      required: ["task", "stakes"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; stakes: string }
      const task = checked(input.task)
      if (!isStakes(input.stakes)) throw new Error(`Stakes must be "low" or "high", not "${input.stakes}".`)
      const stakes: Stakes = input.stakes
      const before = (await loadTask(store, task))?.stakes
      const same = before === stakes
      if (!same) await upsertTask(store, task, { stakes })
      const next = stakes === "high"
        ? `High stakes. Stakes do not choose the model. Send worker "[impl] ${task}".`
        : `Low stakes. Send worker "[impl] ${task}".`
      return { content: `${stakesLine(stakes)}\n${next}\n${same ? "Already recorded" : "Recorded"}.` }
    },
  }
}

export const findingsLine = (findings: Findings, citations?: string) =>
  `Findings: ${findings}${citations ? ` (${citations})` : ""}`

// Records confirmation of a reviewer or scout finding before escalate or repair.
export function findingsTool(cfg: Config, store: Store) {
  return {
    name: "task_findings",
    description: renderTemplate(cfg.reviewAxes ? "tools/findings-axes.md" : "tools/findings.md"),
    input: {
      type: "object",
      properties: {
        task: taskId,
        findingId: { type: "string", description: "Resolve one issue. Supply only task to list IDs." },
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
      const input = raw as { task: string; findingId?: string; resolution?: string; reason?: string; findings: string; citations?: string; axis?: string }
      const task = checked(input.task)
      const { findingId, resolution } = input
      if (findingId !== undefined || resolution !== undefined || input.reason !== undefined) {
        if (!findingId || (resolution !== "fixed" && resolution !== "exception") || input.findings !== undefined)
          throw new Error("Supply findingId and resolution separately from aggregate findings.")
        const reason = input.reason?.trim()
        if (resolution === "exception" && !reason) throw new Error("An exception requires a reason.")
        const saved = await upsertTask(store, task, current => {
          if (current?.reviewStale) throw new Error("Repeat the stale review before task_findings.")
          if (!current?.reviewFindings?.some(item => item.id === findingId)) throw new Error(`Unknown finding: ${findingId}`)
          const reviewFindings = current.reviewFindings.map(item => item.id === findingId ? { ...item, resolution, reason } as const : item)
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
      if (cfg.reviewAxes && findings === "confirmed" && citations && !axisCitationOk(citations, axis))
        throw new Error(
          `Confirmed findings need a citation: file:line plus the standard name, or the AC sentence. Re-read the axis report, then call again.`,
        )
      const before = await loadTask(store, task)
      if (before?.reviewStale) throw new Error(`Stale review for ${task}. Implementation changed or cannot be checked. Repeat the stale review before task_findings.`)
      if (
        cfg.reviewAxes &&
        !reviewSettled(before) &&
        (before?.findings === "pending" || before?.reviewStandards || before?.reviewSpec || before?.stakes === "high")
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
      return { content: `${findingsLine(findings, citations)}${axisNote}\n${next}\n${same ? "Already recorded" : "Recorded"}.` }
    },
  }
}
