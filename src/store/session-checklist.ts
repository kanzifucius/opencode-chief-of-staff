import { withFileLock } from "./atomic.ts"
import type { Store } from "./paths.ts"
import { listTasks, loadTask, onTaskWrite, upsertTask, type TaskFile } from "./tasks.ts"
import {
  applyTasksBlock,
  sessionBriefFile,
  entryFromTask,
  findSessionBrief,
  loadSessionBrief,
  saveSessionBrief,
  taskBoundToBrief,
  tasksOf,
  type SaveBriefOptions,
  type SessionBrief,
  type SessionTaskEntry,
} from "./session-codec.ts"

/**
 * Regenerate the session brief checklist from task records (SSOT).
 * Live bound tasks appear open; previously checked-off entries whose task files are gone stay closed.
 * Copies Done when / AC from a legacy checklist entry onto the task file when the task lacks them.
 */
export async function syncSessionChecklist(
  store: Store,
  sessionRef: string,
  options: SaveBriefOptions & { closing?: SessionTaskEntry } = {},
): Promise<SessionBrief | undefined> {
  const brief = await findSessionBrief(store, sessionRef)
  if (!brief) return undefined

  const allTasks = await listTasks(store)
  const live = allTasks.filter((task) => taskBoundToBrief(task, brief))

  // Lift Done when / AC from checklist onto task files when missing (legacy dual-write cleanup).
  for (const task of live) {
    const prior = brief.tasks.find((entry) => entry.id === task.task)
    if (!prior) continue
    const doneWhen = task.doneWhen || prior.doneWhen
    const ac = task.ac || prior.ac
    if ((doneWhen && doneWhen !== task.doneWhen) || (ac && ac !== task.ac)) {
      await upsertTask(
        store,
        task.task,
        (latest) => ({
          ...(!latest?.doneWhen && prior.doneWhen ? { doneWhen: prior.doneWhen } : {}),
          ...(!latest?.ac && prior.ac ? { ac: prior.ac } : {}),
        }),
        { skipChecklistSync: true },
      )
    }
  }

  // Legacy upserts take task locks. Finish them before acquiring the canonical brief lock.
  const lock = `${await sessionBriefFile(store, brief.session)}.lock`
  return withFileLock(lock, "brief", async () => {
    const current = await loadSessionBrief(store, brief.session)
    if (!current) return undefined
    return regenerate(store, current, options)
  })
}

async function regenerate(
  store: Store,
  brief: SessionBrief,
  options: SaveBriefOptions & { closing?: SessionTaskEntry },
) {
  const closing = options.closing
  const closingId = closing?.id
  const refreshed = await listTasks(store)
  // While closing, the task file may still exist — treat it as closed for this sync.
  const liveNow = refreshed.filter(
    (task) => taskBoundToBrief(task, brief) && task.task !== closingId,
  )
  const liveIdsNow = new Set(liveNow.map((task) => task.task))

  const closedKept = brief.tasks.filter((entry) => !entry.open && !liveIdsNow.has(entry.id))
  const closed = [...closedKept]
  if (closing) {
    const next = { ...closing, open: false as const, status: closing.status ?? "done" }
    const index = closed.findIndex((entry) => entry.id === closing.id)
    if (index >= 0) closed[index] = next
    else closed.push(next)
  }

  // Stable order: existing brief order for surviving ids, then new live tasks, then closed ledger.
  const order: string[] = []
  for (const entry of brief.tasks) {
    if (liveIdsNow.has(entry.id) || closed.some((c) => c.id === entry.id)) {
      if (!order.includes(entry.id)) order.push(entry.id)
    }
  }
  for (const task of liveNow) {
    if (!order.includes(task.task)) order.push(task.task)
  }
  for (const entry of closed) {
    if (!order.includes(entry.id)) order.push(entry.id)
  }

  const byLive = new Map(liveNow.map((task) => [task.task, task]))
  const byClosed = new Map(closed.map((entry) => [entry.id, entry]))
  const tasks: SessionTaskEntry[] = order.map((id) => {
    const task = byLive.get(id)
    if (task) return entryFromTask(task, true)
    return byClosed.get(id) ?? { id, title: id, open: false, status: "done" }
  })

  if (applyTasksBlock(brief.body, tasks).body === brief.body) return brief
  return saveSessionBrief(store, { ...brief, tasks }, { checklistOnly: true, backupIfMigrating: options.backupIfMigrating !== false })
}

// Append is now a sync from task records. Prefer task_open (writes the task, then syncs).
// Kept for callers that already wrote the task file. Refuses a closed brief or duplicate id.
export async function appendSessionTask(
  store: Store,
  sessionID: string,
  entry: SessionTaskEntry,
): Promise<SessionBrief> {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) {
    throw new Error(
      `No session brief for ${sessionID}. Call brief_ensure first, then task_open.`,
    )
  }
  if (brief.status === "closed") {
    throw new Error(
      `Session brief ${brief.session} is closed. Open a new chief session (or reopen the brief) before adding tasks.`,
    )
  }
  if (brief.tasks.some((task) => task.id === entry.id)) {
    throw new Error(`Task ${entry.id} is already on the session brief for ${brief.session}.`)
  }
  const synced = await syncSessionChecklist(store, brief.session)
  if (!synced) throw new Error(`No session brief for ${sessionID}.`)
  // If the task file is not bound yet, fall back to writing the entry then syncing again after bind.
  if (!synced.tasks.some((task) => task.id === entry.id)) {
    return saveSessionBrief(store, {
      ...synced,
      tasks: [...synced.tasks, { ...entry, open: entry.open !== false }],
    })
  }
  return synced
}

export async function updateSessionTask(
  store: Store,
  sessionID: string,
  taskId: string,
  patch: Partial<SessionTaskEntry>,
): Promise<SessionBrief> {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) throw new Error(`No session brief for ${sessionID}.`)
  const index = brief.tasks.findIndex((task) => task.id === taskId)
  if (index < 0) throw new Error(`Task ${taskId} is not on the session brief for ${brief.session}.`)
  if (patch.open === false) {
    const prior = brief.tasks[index]
    const closing: SessionTaskEntry = {
      ...prior,
      ...patch,
      id: taskId,
      open: false,
      status: patch.status ?? prior.status ?? "done",
    }
    const synced = await syncSessionChecklist(store, brief.session, { closing })
    if (!synced) throw new Error(`No session brief for ${sessionID}.`)
    return synced
  }
  const synced = await syncSessionChecklist(store, brief.session)
  if (!synced) throw new Error(`No session brief for ${sessionID}.`)
  return synced
}

// Keep the session checklist aligned whenever checklist-visible task fields change.
onTaskWrite(async (store, file, _before, options) => {
  if (options.skipChecklistSync || !file.briefSession) return
  await syncSessionChecklist(store, file.briefSession)
})
