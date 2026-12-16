import { withFileLock } from "./atomic.ts"
import type { Store } from "./paths.ts"
import { listTasks, onTaskWrite, upsertTask } from "./tasks.ts"
import {
  applyTasksBlock,
  sessionDocFile,
  entryFromTask,
  findSessionDoc,
  loadSessionDoc,
  saveSessionDoc,
  taskBoundToDoc,
  type SessionDoc,
  type SessionTaskEntry,
} from "./session-codec.ts"

/**
 * Regenerate the session checklist from task records (SSOT).
 * Live bound tasks appear open; previously checked-off entries whose task files are gone stay closed.
 * Copies Done when / AC from a legacy checklist entry onto the task file when the task lacks them.
 */
export async function syncSessionChecklist(
  store: Store,
  sessionRef: string,
  options: { closing?: SessionTaskEntry } = {},
): Promise<SessionDoc | undefined> {
  const doc = await findSessionDoc(store, sessionRef)
  if (!doc) return undefined

  const allTasks = await listTasks(store)
  const live = allTasks.filter((task) => taskBoundToDoc(task, doc))

  // Lift Done when / AC from checklist onto task files when missing (legacy dual-write cleanup).
  for (const task of live) {
    const prior = doc.tasks.find((entry) => entry.id === task.task)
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

  // Legacy upserts take task locks. Finish them before acquiring the canonical doc lock.
  const lock = `${await sessionDocFile(store, doc.session)}.lock`
  return withFileLock(lock, "doc", async () => {
    const current = await loadSessionDoc(store, doc.session)
    if (!current) return undefined
    return regenerate(store, current, options)
  })
}

async function regenerate(
  store: Store,
  doc: SessionDoc,
  options: { closing?: SessionTaskEntry },
) {
  const closing = options.closing
  const closingId = closing?.id
  const refreshed = await listTasks(store)
  // While closing, the task file may still exist — treat it as closed for this sync.
  const liveNow = refreshed.filter(
    (task) => taskBoundToDoc(task, doc) && task.task !== closingId,
  )
  const liveIdsNow = new Set(liveNow.map((task) => task.task))

  const closedKept = doc.tasks.filter((entry) => !entry.open && !liveIdsNow.has(entry.id))
  const closed = [...closedKept]
  if (closing) {
    const next = { ...closing, open: false as const, status: closing.status ?? "done" }
    const index = closed.findIndex((entry) => entry.id === closing.id)
    if (index >= 0) closed[index] = next
    else closed.push(next)
  }

  // Stable order: existing doc order for surviving ids, then new live tasks, then closed ledger.
  const order: string[] = []
  for (const entry of doc.tasks) {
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

  if (JSON.stringify(tasks) === JSON.stringify(doc.tasks) && applyTasksBlock(doc.body, tasks).body === doc.body) return doc
  return saveSessionDoc(store, { ...doc, tasks }, { checklistOnly: true })
}

// Append is now a sync from task records. Prefer task_open (writes the task, then syncs).
// Kept for callers that already wrote the task file. Refuses a closed session or duplicate id.
export async function appendSessionTask(
  store: Store,
  sessionID: string,
  entry: SessionTaskEntry,
): Promise<SessionDoc> {
  const doc = await findSessionDoc(store, sessionID)
  if (!doc) {
    throw new Error(
      `No session for ${sessionID}. Call session_start first, then task_open.`,
    )
  }
  if (doc.status === "closed") {
    throw new Error(
      `Session ${doc.session} is closed. Open a new chief session (or reopen the session) before adding tasks.`,
    )
  }
  if (doc.tasks.some((task) => task.id === entry.id)) {
    throw new Error(`Task ${entry.id} is already on the session for ${doc.session}.`)
  }
  const synced = await syncSessionChecklist(store, doc.session)
  if (!synced) throw new Error(`No session for ${sessionID}.`)
  // If the task file is not bound yet, fall back to writing the entry then syncing again after bind.
  if (!synced.tasks.some((task) => task.id === entry.id)) {
    return saveSessionDoc(store, {
      ...synced,
      tasks: [...synced.tasks, { ...entry, open: entry.open !== false }],
    }, { checklist: true })
  }
  return synced
}

export async function updateSessionTask(
  store: Store,
  sessionID: string,
  taskId: string,
  patch: Partial<SessionTaskEntry>,
): Promise<SessionDoc> {
  const doc = await findSessionDoc(store, sessionID)
  if (!doc) throw new Error(`No session for ${sessionID}.`)
  const index = doc.tasks.findIndex((task) => task.id === taskId)
  if (index < 0) throw new Error(`Task ${taskId} is not on the session for ${doc.session}.`)
  if (patch.open === false) {
    const prior = doc.tasks[index]
    const closing: SessionTaskEntry = {
      ...prior,
      ...patch,
      id: taskId,
      open: false,
      status: patch.status ?? prior.status ?? "done",
    }
    const synced = await syncSessionChecklist(store, doc.session, { closing })
    if (!synced) throw new Error(`No session for ${sessionID}.`)
    return synced
  }
  const synced = await syncSessionChecklist(store, doc.session)
  if (!synced) throw new Error(`No session for ${sessionID}.`)
  return synced
}

// Keep the session checklist aligned whenever checklist-visible task fields change.
onTaskWrite(async (store, file, _before, options) => {
  if (options.skipChecklistSync || !file.sessionKey) return
  await syncSessionChecklist(store, file.sessionKey)
})
