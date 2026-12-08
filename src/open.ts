import { deriveTaskId, isTaskId, takenTaskIds, type Store } from "./state.ts"
import { loadTask, upsertTask } from "./tasks.ts"

export type OpenInput = {
  // Human title stored on the task record and shown on the board / task_status.
  title: string
  // Optional work-item or ticket key, for example ope-10 or billing. Prefixed onto the derived id.
  workItem?: string
  // Explicit id when the caller already chose one. Must pass isTaskId and must be free.
  task?: string
}

export type OpenResult = {
  task: string
  title: string
  created: boolean
}

// Opens a task with a stable readable id. The id is the filename key for briefs, worktrees and close.
export async function openTask(store: Store, input: OpenInput): Promise<OpenResult> {
  const title = input.title.trim()
  if (!title) throw new Error("A title is required to open a task.")
  const taken = await takenTaskIds(store)
  let task = input.task?.trim() || ""
  if (task) {
    if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
    if (taken.has(task)) {
      const existing = await loadTask(store, task)
      if (existing) throw new Error(`${task} already exists. Reuse that id, or pick another.`)
      throw new Error(`${task} is already used under ${store.stateDir}/. Pick another id.`)
    }
  } else {
    task = deriveTaskId({ title, workItem: input.workItem, taken })
  }
  await upsertTask(store, task, { title, status: "queued" })
  return { task, title, created: true }
}

export function formatOpen(result: OpenResult, stateDir = ".chief") {
  return `Opened ${result.task}. Title: ${result.title}. Use this id for the brief (${stateDir}/briefs/${result.task}.md), worktree, and every later tool. Do not rename it.`
}

export function openTool(store: Store) {
  return {
    name: "task_open",
    description:
      `Open a new task and allocate a stable readable id from the title (optional workItem prefix, collision-safe). Writes ${store.stateDir}/tasks/<id>.md with the title. Pass task to choose the id yourself. Existing opaque ids such as T-12 stay valid; this only creates new ones.`,
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short human title for the board and task_status, for example Fix invoice rounding.",
        },
        workItem: {
          type: "string",
          description: "Optional work-item or ticket key prefixed onto the id, for example ope-10 or billing.",
        },
        task: {
          type: "string",
          description: "Optional explicit task id. Must match /^[A-Za-z0-9][\\w.-]*$/ and must not already exist.",
        },
      },
      required: ["title"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as OpenInput
      const result = await openTask(store, {
        title: String(input.title ?? ""),
        workItem: input.workItem !== undefined ? String(input.workItem) : undefined,
        task: input.task !== undefined ? String(input.task) : undefined,
      })
      return { content: formatOpen(result, store.stateDir) }
    },
  }
}
