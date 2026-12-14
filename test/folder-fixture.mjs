import { mkdir, writeFile } from "node:fs/promises"
import {
  UNBOUND_FOLDER,
  folderPath,
  moveTaskFiles,
  readIndex,
  reportPath,
  taskPath,
  worktreePath,
  writeIndex,
} from "../src/store/layout.ts"
import { exists } from "../src/store/paths.ts"

export { reportPath, taskPath, worktreePath }

// A task written before its brief exists stays unbound until the brief file is written.
export async function plantTaskFile(store, file, body) {
  const brief = file.briefSession
  const folder = brief && await exists(store.file("sessions", brief, "brief.md"))
    ? `sessions/${brief}`
    : UNBOUND_FOLDER
  await mkdir(folderPath(store, folder, "tasks"), { recursive: true })
  await writeFile(folderPath(store, folder, "tasks", `${file.task}.md`), body)
  await writeIndex(store, file.task, folder)
  return folder
}

export async function plantBriefFile(store, session, body, taskIds = []) {
  const folder = `sessions/${session}`
  await mkdir(store.file("sessions", session), { recursive: true })
  await writeFile(store.file("sessions", session, "brief.md"), body)
  for (const id of taskIds) {
    const current = await readIndex(store, id)
    if (current && current !== folder) await moveTaskFiles(store, id, folder)
    else await writeIndex(store, id, folder)
  }
}

export async function plantWorktreeFile(store, fileId, record) {
  const owner = typeof record.task === "string" ? record.task : fileId
  const folder = (await readIndex(store, owner)) ?? (await readIndex(store, fileId)) ?? UNBOUND_FOLDER
  await mkdir(folderPath(store, folder, "worktrees"), { recursive: true })
  await writeFile(folderPath(store, folder, "worktrees", `${fileId}.json`), `${JSON.stringify(record, null, 2)}\n`)
  if (fileId === owner && !(await readIndex(store, owner))) await writeIndex(store, owner, folder)
}

export function unboundReport(store, name) {
  return store.file("sessions", "_unbound", "reports", name)
}
