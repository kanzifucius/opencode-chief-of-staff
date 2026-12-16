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

export async function plantDocFile(store, session, body, taskIds = []) {
  const folder = `sessions/${session}`
  await mkdir(store.file("sessions", session), { recursive: true })
  await writeFile(store.file("sessions", session, "spec.md"), body)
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
