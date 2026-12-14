import { loadTask, upsertTask } from "../store/tasks.ts"
import type { Store } from "../store/paths.ts"

function oneLine(raw: unknown, field: string): string {
  const text = String(raw ?? "").trim()
  if (!text) throw new Error(`task_prototype needs ${field}.`)
  if (/\r|\n/.test(text)) throw new Error(`task_prototype ${field} must be one line.`)
  return text
}

// Records the verdict that settled an open design choice. A separate prototype task can be
// named here; its branch stays off the product PR unless the chief marks it as the implementation.
export function prototypeTool(store: Store) {
  return {
    name: "task_prototype",
    description:
      `Record a prototype verdict on ${store.stateDir}/tasks/<id>.md. Pass the verdict and the question it settled. Optional prototypeTask names the separate throwaway task. Optional implements says that throwaway task's verdict is the implementation, so task_pr may open its pull request.`,
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: "Product task id, or the prototype task id when implements is true." },
        verdict: { type: "string", description: "The runnable answer. Stored as prototype: on the product task." },
        question: { type: "string", description: "The design question this verdict settled." },
        prototypeTask: {
          type: "string",
          description: "Optional separate task whose branch holds the prototype. task_pr refuses that branch unless implements is recorded.",
        },
        implements: {
          type: "boolean",
          description: "When true, the chief says this prototype task's verdict is the implementation. Required before task_pr on a prototype task.",
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as {
        task?: unknown
        verdict?: unknown
        question?: unknown
        prototypeTask?: unknown
        implements?: unknown
      }
      const task = String(input.task ?? "").trim()
      const existing = await loadTask(store, task)
      if (!existing) throw new Error(`No task record for ${task}. Call task_open first.`)

      if (input.implements === true) {
        if (!existing.prototypeOf) {
          throw new Error(`${task} is not a prototype task. Name it as prototypeTask when recording the product verdict.`)
        }
        await upsertTask(store, task, { prototypeImplements: true })
        return { content: `Recorded that ${task} is the implementation.` }
      }

      const verdict = oneLine(input.verdict, "a verdict")
      const question = oneLine(input.question, "the question it settled")
      await upsertTask(store, task, { prototype: verdict, prototypeQuestion: question })

      const prototypeTask = String(input.prototypeTask ?? "").trim()
      if (prototypeTask) {
        if (prototypeTask === task) throw new Error("prototypeTask must be a different task from the product task.")
        const other = await loadTask(store, prototypeTask)
        if (!other) throw new Error(`No task record for ${prototypeTask}. Open the prototype task first.`)
        await upsertTask(store, prototypeTask, { prototypeOf: task })
      }
      return { content: `Recorded prototype verdict for ${task}.` }
    },
  }
}
