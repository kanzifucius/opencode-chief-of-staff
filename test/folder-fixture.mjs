import { dbSaveSession } from "../src/store/session-db.ts"
import { renderSessionDoc } from "../src/store/session-codec.ts"
import { mkdir, writeFile } from "node:fs/promises"
import { exists } from "../src/store/paths.ts"
import {
  folderPath,
  moveTaskFiles,
  reportPath,
  taskFolder,
  taskPath,
} from "../src/store/layout.ts"
import { dbInsertTask, normalizeTask } from "../src/store/task-db.ts"
import { renderTask } from "../src/store/task-codec.ts"
import { loadTask, upsertTask as rawUpsertTask } from "../src/store/tasks.ts"
import { saveWorktree } from "../src/store/worktrees.ts"

export { reportPath, taskPath }

export const DEFAULT_SESSION = "t-default"

// Every task belongs to a session. A fixture task with none lands on this one, created on first use.
export async function ensureDefaultSession(store) {
  if (await exists(store.file("sessions", DEFAULT_SESSION, "spec.md"))) return DEFAULT_SESSION
  await plantDocFile(store, DEFAULT_SESSION, { title: "Default fixture session", tasks: [], decisions: [], problem: "", solution: "" })
  return DEFAULT_SESSION
}

// Task state goes through the database; a task with no session is put on the default fixture session.
export async function sessionedPatch(store, task, patch) {
  if (patch.sessionKey || (await loadTask(store, task))?.sessionKey) return patch
  return { ...patch, sessionKey: await ensureDefaultSession(store) }
}

// upsertTask for tests: a task with no session goes onto the default fixture session.
export async function upsertTask(store, task, patch, options) {
  return rawUpsertTask(store, task, typeof patch === "function" ? patch : await sessionedPatch(store, task, patch), options)
}

export async function plantTaskFile(store, file, body) {
  const { task, updated, ...raw } = file
  const patch = await sessionedPatch(store, task, raw)
  const saved = await upsertTask(store, task, patch)
  if (body) await writeFile(await taskPath(store, task), renderTask(saved, body))
  return taskFolder(store, task)
}

// A session is its row in chief.sqlite plus a readable spec.md view. Pass a doc object, or a body for a view only.
export async function plantDocFile(store, session, bodyOrDoc, taskIds = [], extraBody = "") {
  const folder = `sessions/${session}`
  await mkdir(store.file("sessions", session), { recursive: true })
  let body = bodyOrDoc
  if (typeof bodyOrDoc === "object") {
    const doc = { specSeam: false, ...bodyOrDoc }
    dbSaveSession(store.openDb(), {
      session, slug: doc.slug, chats: doc.sessions ?? [session], title: doc.title ?? session, status: doc.status ?? "open",
      grill: doc.grill, grillReason: doc.grillReason, decisions: doc.decisions ?? [], checklist: doc.tasks ?? [],
      tickets: doc.tickets, specSeam: doc.specSeam, retro: doc.retro, updated: doc.updated ?? "2026-01-01T00:00:00.000Z",
    })
    body = renderSessionDoc({ ...doc, sessions: doc.sessions ?? [session], body: doc.body ?? "" })
  }
  await writeFile(store.file("sessions", session, "spec.md"), `${body}${extraBody}`)
  for (const id of taskIds) {
    const row = await loadTask(store, id)
    if (!row) continue
    await rawUpsertTask(store, id, { sessionKey: session })
  }
}

export async function plantWorktreeFile(store, fileId, record) {
  await saveWorktree(store, record.task ?? fileId, record)
}

// A report no task claims, in a session folder. Reconcile finds it there.
export function unboundReport(store, name, session = DEFAULT_SESSION) {
  return store.file("sessions", session, "reports", name)
}

// A row from before sessions were required: no session key. Only a database written long ago holds one.
export function plantLegacyRow(store, task) {
  dbInsertTask(store.openDb(), normalizeTask({ task, status: "queued" }))
}
