import { createHash } from "node:crypto"
import { archiveTask, terminalRecord, type TerminalState, type TerminalTask } from "./history.ts"
import type { TaskId } from "./identifiers.ts"
import type { Store } from "./paths.ts"
import { applyTaskPatch, listTasks, loadTask, taskSnapshot, upsertTask, withTaskLock, type TaskFile, type TaskPatch } from "./tasks.ts"

type Change = TaskPatch | ((current: TaskFile) => TaskPatch | Promise<TaskPatch>)

export interface TaskRepository {
  get(id: TaskId): Promise<TaskFile | undefined>
  list(): Promise<TaskFile[]>
  create(id: TaskId, patch: TaskPatch): Promise<TaskFile>
  update(id: TaskId, change: Change): Promise<TaskFile>
  /** Record this generation once. Close owns removal after successful cleanup. */
  archive(id: TaskId, terminal: TerminalState, outcome?: string, commit?: string): Promise<TerminalTask>
}

function required(id: TaskId, file?: TaskFile) {
  if (!file) throw new Error(`${id} does not exist.`)
  return file
}

type Mutate = (id: TaskId, derive: (file?: TaskFile) => TaskPatch | Promise<TaskPatch>) => Promise<TaskFile>

function mutations(mutate: Mutate): Pick<TaskRepository, "create" | "update"> {
  return {
    create: (id, patch) => mutate(id, current => {
      if (current) throw new Error(`${id} already exists.`)
      return patch
    }),
    update: (id, change) => mutate(id, current => {
      const file = required(id, current)
      return typeof change === "function" ? change(structuredClone(file)) : change
    }),
  }
}

export function markdownTasks(store: Store): TaskRepository {
  return {
    get: id => loadTask(store, id),
    list: () => listTasks(store),
    ...mutations((id, derive) => upsertTask(store, id, derive)),
    archive: (id, terminal, outcome, commit) => withTaskLock(store, id, async () =>
      archiveTask(store, required(id, await loadTask(store, id)), terminal, outcome, commit)),
  }
}

export function memoryTasks(): TaskRepository {
  const active = new Map<TaskId, TaskFile>()
  const history = new Map<TaskFile, TerminalTask>()
  const pending = new Map<TaskId, Promise<unknown>>()

  async function serial<T>(id: TaskId, run: () => Promise<T>): Promise<T> {
    const next = (pending.get(id) ?? Promise.resolve()).then(run, run)
    pending.set(id, next)
    try {
      return await next
    } finally {
      if (pending.get(id) === next) pending.delete(id)
    }
  }

  return {
    get: async id => structuredClone(active.get(id)),
    list: async () => structuredClone([...active.values()].sort((a, b) => a.task.localeCompare(b.task))),
    ...mutations((id, derive) => serial(id, async () => {
      const current = active.get(id)
      const next = applyTaskPatch(id, current, await derive(current))
      active.set(id, taskSnapshot(next))
      return structuredClone(next)
    })),
    archive: (id, terminal, outcome, commit) => serial(id, async () => {
      const file = required(id, active.get(id))
      const previous = history.get(file)
      if (previous && previous.terminal !== terminal) throw new Error(`${id} already archived as ${previous.terminal}.`)
      if (previous) return structuredClone(previous)
      const revision = createHash("sha256").update(JSON.stringify(file)).digest("hex")
      const record = terminalRecord(file, revision, terminal, outcome, commit)
      history.set(file, record)
      return structuredClone(record)
    }),
  }
}
