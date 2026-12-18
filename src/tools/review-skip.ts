import { renderTemplate } from "../templates.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import { loadTask, upsertTask, type TaskFile } from "../store/tasks.ts"

const SKIPPABLE = ["queued", "running", "in-review", "done"] as const

// Why review cannot be skipped any more: a reviewer ran or findings were raised, so those results must be settled.
export function reviewStartedReason(task: TaskFile) {
  if (task.review || task.reviewStandards || task.reviewSpec || task.reviewStandardsSession || task.reviewSpecSession)
    return "a review has already started"
  if (task.reviewStale) return "its review is stale"
  if (task.reviewFindings?.length || task.findings) return "review findings exist"
}

// Lets the chief mark one low-risk task as not needing review, with the reason kept on the task.
export function reviewSkipTool(store: Store) {
  return {
    name: "task_review_skip",
    description: renderTemplate("tools/review-skip.md"),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/task-id.md") },
        reason: { type: "string", description: renderTemplate("tools/review-skip-reason.md") },
        clear: { type: "boolean", description: "Remove the skip so review is required again." },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; reason?: unknown; clear?: boolean }
      const task = String(input.task ?? "")
      if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
      const existing = await loadTask(store, task)
      if (!existing) throw new Error(`No task record for ${task}.`)
      if (input.clear === true) {
        if (!existing.reviewSkipped) return { content: `Review was not skipped for ${task}.` }
        await upsertTask(store, task, { reviewSkipped: undefined, reviewSkippedAt: undefined })
        return { content: `Cleared the review skip for ${task}. Review is required again: send [review/standards] ${task} and [review/spec] ${task} before close.` }
      }
      const reason = typeof input.reason === "string" ? input.reason.replace(/\s+/g, " ").trim() : ""
      if (!reason) throw new Error("A reason is required: one line saying why review is not needed.")
      const saved = await upsertTask(store, task, current => {
        if (!current) throw new Error(`No task record for ${task}.`)
        if (!(SKIPPABLE as readonly string[]).includes(current.status))
          throw new Error(`${task} is ${current.status}. Skip review only on a queued, running, in-review or done task.`)
        const started = reviewStartedReason(current)
        if (started) throw new Error(`Cannot skip review for ${task}: ${started}. Finish that review instead.`)
        const finished = current.status === "in-review" && current.execution === "done"
        return {
          reviewSkipped: reason,
          reviewSkippedAt: new Date().toISOString(),
          ...(finished ? { status: "done" as const } : {}),
        }
      })
      return { content: `Review skipped for ${task}: ${saved.reviewSkipped}. Close needs a passing task_verify and no review. Status: ${saved.status}.` }
    },
  }
}
