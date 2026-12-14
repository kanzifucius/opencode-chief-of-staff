import { loadTask, upsertTask } from "../store/tasks.ts"
import type { Store } from "../store/paths.ts"
import { renderTemplate } from "../templates.ts"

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
    description: renderTemplate("tools/prototype.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/prototype-task.md") },
        verdict: { type: "string", description: renderTemplate("tools/prototype-verdict.md") },
        question: { type: "string", description: renderTemplate("tools/prototype-question.md") },
        prototypeTask: {
          type: "string",
          description: renderTemplate("tools/prototype-other.md"),
        },
        implements: {
          type: "boolean",
          description: renderTemplate("tools/prototype-implements.md"),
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
