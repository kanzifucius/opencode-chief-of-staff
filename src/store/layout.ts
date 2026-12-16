import { mkdir, readdir, rename } from "node:fs/promises"
import path from "node:path"
import { exists, isTaskId, type Store } from "./paths.ts"
import { listOptional } from "./optional.ts"
import { dbListSessions, sessionMatches } from "./session-db.ts"
import { dbGetTask } from "./task-db.ts"

// Folder layout for the state directory. Each session owns one folder:
//   sessions/<key>/spec.md (the sessionument), tasks/<id>.md, reports/<id>*.md
// A closed session's folder moves whole to archive/<key>/. Tasks with no doc live in sessions/_unbound/.
// A task's folder follows from its row: its session_key and that session's row (sessions/<key>, or archive/<key> once closed).

export const UNBOUND_FOLDER = "sessions/_unbound"

const REPORT_SUFFIXES = ["", "-standards", "-spec", "-pr"] as const

export function isSafeDocRef(ref: string) {
  return ref.length > 0 && !ref.startsWith(".") && !/[/\\\0]/.test(ref) && !ref.includes("..")
}

const SESSION_FOLDERS = ["tasks", "reports"] as const
export type TaskFileKind = (typeof SESSION_FOLDERS)[number]

// Folder names are relative to the state directory and always use "/".
export function folderPath(store: Store, folder: string, ...parts: string[]) {
  return store.file(...folder.split("/"), ...parts)
}

export function specFile(store: Store, folder: string) {
  return folderPath(store, folder, "spec.md")
}

// Session folders: sessions/<key>/ (key never starts with "_") and archive/<key>/.
export async function listDocFolders(store: Store): Promise<string[]> {
  const folders: string[] = []
  for (const root of ["sessions", "archive"] as const) {
    const names = await listOptional(store.file(root))
    for (const name of names.sort()) {
      if (name.startsWith("_") || name.startsWith(".")) continue
      const folder = `${root}/${name}`
      if (await exists(specFile(store, folder))) folders.push(folder)
    }
  }
  return folders
}

/** Every folder that can hold task files, the unbound folder included. */
export async function listTaskFolders(store: Store): Promise<string[]> {
  const folders = await listDocFolders(store)
  if (await exists(folderPath(store, UNBOUND_FOLDER))) folders.push(UNBOUND_FOLDER)
  return folders
}

/** The folder holding a task's files, derived from its row and its session. */
export async function taskFolder(store: Store, task: string) {
  const db = isTaskId(task) ? store.peekDb() : undefined
  return folderForDoc(store, db ? dbGetTask(db, task)?.file.sessionKey : undefined)
}

/** Path of one per-task file. */
export async function taskFilePath(store: Store, task: string, kind: TaskFileKind, name: string) {
  return folderPath(store, await taskFolder(store, task), kind, name)
}

export const taskPath = (store: Store, task: string) => taskFilePath(store, task, "tasks", `${task}.md`)
export const reportPath = (store: Store, task: string, suffix = "") =>
  taskFilePath(store, task, "reports", `${task}${suffix}.md`)

/** Where a task bound to this session belongs: its folder, archive/<key> once closed, or the unbound folder. */
export async function folderForDoc(store: Store, docRef: string | undefined) {
  if (!docRef || !isSafeDocRef(docRef)) return UNBOUND_FOLDER
  const db = store.peekDb()
  const row = db && dbListSessions(db).find((item) => sessionMatches(item, docRef))
  const key = row?.session ?? docRef
  if (!isSafeDocRef(key)) return UNBOUND_FOLDER
  const folders = row?.status === "closed" ? [`archive/${key}`, `sessions/${key}`] : [`sessions/${key}`, `archive/${key}`]
  for (const folder of folders) {
    if (await exists(specFile(store, folder))) return folder
  }
  return UNBOUND_FOLDER
}

/** Move every per-task file of one task from folder `from` to `to`. */
export async function moveTaskFiles(store: Store, task: string, from: string, to: string) {
  if (from === to) return
  for (const kind of SESSION_FOLDERS) {
    const names = await readdir(folderPath(store, from, kind)).catch(() => [] as string[])
    for (const name of names) {
      const owns = kind === "reports" ? REPORT_SUFFIXES.some((suffix) => name === `${task}${suffix}.md`) : name === `${task}.md`
      if (!owns) continue
      await mkdir(folderPath(store, to, kind), { recursive: true })
      await rename(folderPath(store, from, kind, name), folderPath(store, to, kind, name))
    }
  }
}

export function relativeToState(store: Store, target: string) {
  return path.relative(store.file(), target).split(path.sep).join("/")
}
