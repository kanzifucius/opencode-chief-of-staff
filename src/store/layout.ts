import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { exists, isTaskId, type Store } from "./paths.ts"
import { listOptional } from "./optional.ts"

// Folder layout for the state directory. Each session brief owns one folder:
//   sessions/<key>/brief.md, spec.md, tasks/<id>.md, reports/<id>*.md, worktrees/<id>.json
// A closed brief's folder moves whole to archive/<key>/. Tasks with no brief live in sessions/_unbound/.
// index/<id> holds the folder of that task, so one task is found by id with one index read and no scan.

export const UNBOUND_FOLDER = "sessions/_unbound"

const REPORT_SUFFIXES = ["", "-standards", "-spec", "-pr"] as const

export function isSafeBriefRef(ref: string) {
  return ref.length > 0 && !ref.startsWith(".") && !/[/\\\0]/.test(ref) && !ref.includes("..")
}

const SESSION_FOLDERS = ["tasks", "reports", "worktrees"] as const
export type TaskFileKind = (typeof SESSION_FOLDERS)[number]

export function indexPath(store: Store, task: string) {
  return store.file("index", task)
}

// Folder names are relative to the state directory and always use "/".
export function folderPath(store: Store, folder: string, ...parts: string[]) {
  return store.file(...folder.split("/"), ...parts)
}

export function briefFile(store: Store, folder: string) {
  return folderPath(store, folder, "brief.md")
}

export function specFile(store: Store, folder: string) {
  return folderPath(store, folder, "spec.md")
}

// A folder value read from the index. Only the shapes this module writes are accepted.
export function isTaskFolder(folder: string) {
  return /^sessions\/[^/]+$/.test(folder) || /^archive\/[^/]+$/.test(folder)
}

/** The folder recorded for a task, or undefined when the task has no index entry. */
export async function readIndex(store: Store, task: string): Promise<string | undefined> {
  if (!isTaskId(task)) return undefined
  const text = await readFile(indexPath(store, task), "utf8").catch(() => undefined)
  const folder = text?.trim()
  return folder && isTaskFolder(folder) ? folder : undefined
}

// Write then rename, so a second plugin instance never reads a half-written entry.
export async function writeIndex(store: Store, task: string, folder: string) {
  if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
  if (!isTaskFolder(folder)) throw new Error(`"${folder}" is not a task folder.`)
  await mkdir(store.file("index"), { recursive: true })
  const target = indexPath(store, task)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, `${folder}\n`)
  await rename(tmp, target)
}

export async function removeIndex(store: Store, task: string) {
  await rm(indexPath(store, task), { force: true })
}

/** Every index entry: task id to folder. */
export async function listIndex(store: Store): Promise<Map<string, string>> {
  const names = await listOptional(store.file("index"))
  const found = new Map<string, string>()
  for (const name of names) {
    if (name.endsWith(".tmp") || !isTaskId(name)) continue
    const folder = await readIndex(store, name)
    if (folder) found.set(name, folder)
  }
  return found
}

// Session brief folders: sessions/<key>/ (key never starts with "_") and archive/<key>/.
export async function listBriefFolders(store: Store): Promise<string[]> {
  const folders: string[] = []
  for (const root of ["sessions", "archive"] as const) {
    const names = await listOptional(store.file(root))
    for (const name of names.sort()) {
      if (name.startsWith("_") || name.startsWith(".")) continue
      const folder = `${root}/${name}`
      if (await exists(briefFile(store, folder))) folders.push(folder)
    }
  }
  return folders
}

/** Every folder that can hold task files, the unbound folder included. */
export async function listTaskFolders(store: Store): Promise<string[]> {
  const folders = await listBriefFolders(store)
  if (await exists(folderPath(store, UNBOUND_FOLDER))) folders.push(UNBOUND_FOLDER)
  return folders
}

async function findFolderByWalk(store: Store, kind: TaskFileKind, name: string) {
  for (const folder of await listTaskFolders(store)) {
    if (await exists(folderPath(store, folder, kind, name))) return folder
  }
  return undefined
}

/** Path of one per-task file. The index names the folder; a walk covers a missing or stale entry. */
export async function taskFilePath(store: Store, task: string, kind: TaskFileKind, name: string) {
  const indexed = await readIndex(store, task)
  if (indexed) return folderPath(store, indexed, kind, name)
  const walked = await findFolderByWalk(store, kind, name)
  return folderPath(store, walked ?? UNBOUND_FOLDER, kind, name)
}

export const taskPath = (store: Store, task: string) => taskFilePath(store, task, "tasks", `${task}.md`)
export const reportPath = (store: Store, task: string, suffix = "") =>
  taskFilePath(store, task, "reports", `${task}${suffix}.md`)
export const worktreePath = (store: Store, task: string) => taskFilePath(store, task, "worktrees", `${task}.json`)

// A brief ref is a folder key, a slug, or an attached OpenCode chat id, as taskBoundToBrief accepts.
async function briefMatches(store: Store, folder: string, ref: string) {
  const key = folder.split("/")[1] ?? ""
  if (key === ref) return true
  const text = await readFile(briefFile(store, folder), "utf8").catch(() => "")
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ""
  for (const line of head.split("\n")) {
    const slug = /^slug:\s*(.+)$/.exec(line)?.[1]?.trim()
    if (slug === ref) return true
    const sessions = /^sessions:\s*(.+)$/.exec(line)?.[1]
    if (sessions?.split(",").map((part) => part.trim()).includes(ref)) return true
  }
  return false
}

/** Where a new or rebound task belongs: the brief's folder, or the unbound folder. */
export async function folderForBrief(store: Store, briefRef: string | undefined) {
  if (!briefRef || !isSafeBriefRef(briefRef)) return UNBOUND_FOLDER
  for (const folder of [`sessions/${briefRef}`, `archive/${briefRef}`]) {
    if (await exists(briefFile(store, folder))) return folder
  }
  for (const folder of await listBriefFolders(store)) {
    if (await briefMatches(store, folder, briefRef)) return folder
  }
  return UNBOUND_FOLDER
}

/** Move every per-task file of one task from its current folder to `to`, then point the index there. */
export async function moveTaskFiles(store: Store, task: string, to: string) {
  const from = (await readIndex(store, task)) ?? (await findFolderByWalk(store, "tasks", `${task}.md`))
  if (from && from !== to) {
    for (const kind of SESSION_FOLDERS) {
      const names = await readdir(folderPath(store, from, kind)).catch(() => [] as string[])
      for (const name of names) {
        const owns = kind === "reports" ? REPORT_SUFFIXES.some((suffix) => name === `${task}${suffix}.md`) : name === `${task}.md` || name === `${task}.json`
        if (!owns) continue
        await mkdir(folderPath(store, to, kind), { recursive: true })
        await rename(folderPath(store, from, kind, name), folderPath(store, to, kind, name))
      }
    }
  }
  await writeIndex(store, task, to)
}

export function relativeToState(store: Store, target: string) {
  return path.relative(store.file(), target).split(path.sep).join("/")
}
