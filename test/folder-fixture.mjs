import { dbSaveSession } from "../src/store/session-db.ts"
import { renderSessionDoc } from "../src/store/session-codec.ts"
import { mkdir, writeFile } from "node:fs/promises"
import {
  UNBOUND_FOLDER,
  folderPath,
  moveTaskFiles,
  readIndex,
  reportPath,
  taskPath,
  writeIndex,
} from "../src/store/layout.ts"
import { renderTask } from "../src/store/task-codec.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { saveWorktree } from "../src/store/worktrees.ts"

export { reportPath, taskPath }

// Task state goes through the database. A task written before its doc exists stays unbound until the doc file is written.
export async function plantTaskFile(store, file, body) {
  const { task, updated, ...patch } = file
  const saved = await upsertTask(store, task, patch)
  if (body) await writeFile(await taskPath(store, task), renderTask(saved, body))
  return readIndex(store, task)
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
    const current = await readIndex(store, id)
    if (current && current !== folder) await moveTaskFiles(store, id, folder)
    else await writeIndex(store, id, folder)
  }
}

export async function plantWorktreeFile(store, fileId, record) {
  await saveWorktree(store, record.task ?? fileId, record)
}

export function unboundReport(store, name) {
  return store.file("sessions", "_unbound", "reports", name)
}
