import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { renderTemplate } from "../templates.ts"
import { exists, type Store } from "./paths.ts"
import {
  FLAT_LAYOUT_MESSAGE,
  LAYOUT_VERSION,
  UNBOUND_FOLDER,
  briefFile,
  flatLayoutPresent,
  folderPath,
  layoutFile,
  repairIndex,
  writeIndex,
} from "./layout.ts"

export type MigrateResult = {
  migrated: boolean
  moved: string[]
  notes: string[]
}

const FLAT_KINDS = ["tasks", "reports", "worktrees", "briefs"] as const

function statusOf(text: string) {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ""
  return /^status:\s*closed\s*$/m.test(head)
}

function briefSessionOf(text: string) {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ""
  const line = head.split("\n").find((row) => row.startsWith("brief_session:"))
  return line?.slice("brief_session:".length).trim() || undefined
}

async function renameIfPresent(from: string, to: string, moved: string[]) {
  if (!(await exists(from))) return
  if (await exists(to)) throw new Error(`${to} already exists. Nothing further was moved.`)
  await mkdir(path.dirname(to), { recursive: true })
  await rename(from, to)
  moved.push(`${path.basename(from)} -> ${to}`)
}

/** Move a flat store into one folder per brief. A store that is already on the folder layout is left alone. */
export async function migrateLayout(store: Store): Promise<MigrateResult> {
  const moved: string[] = []
  const notes: string[] = []
  if (!(await flatLayoutPresent(store))) {
    await writeLayout(store)
    notes.push(...(await repairIndex(store)))
    return { migrated: false, moved, notes }
  }

  const sessionNames = await readdir(store.file("sessions")).catch(() => [] as string[])
  const briefKeys = new Map<string, string>()
  for (const name of sessionNames) {
    if (name.startsWith("_") || !name.endsWith(".md") || name.endsWith(".spec.md")) continue
    const key = name.slice(0, -3)
    const text = await readFile(store.file("sessions", name), "utf8")
    const folder = statusOf(text) ? `archive/${key}` : `sessions/${key}`
    await mkdir(folderPath(store, folder), { recursive: true })
    await renameIfPresent(store.file("sessions", name), briefFile(store, folder), moved)
    await renameIfPresent(store.file("sessions", `${name}.bak`), `${briefFile(store, folder)}.bak`, moved)
    await renameIfPresent(store.file("sessions", `${key}.spec.md`), folderPath(store, folder, "spec.md"), moved)
    briefKeys.set(key, folder)
    const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ""
    const slug = /^slug:\s*(.+)$/m.exec(head)?.[1]?.trim()
    if (slug) briefKeys.set(slug, folder)
    const sessions = /^sessions:\s*(.+)$/m.exec(head)?.[1]
    for (const id of sessions?.split(",").map((part) => part.trim()).filter(Boolean) ?? []) briefKeys.set(id, folder)
  }

  const folderOf = new Map<string, string>()
  const taskNames = await readdir(store.file("tasks")).catch(() => [] as string[])
  for (const name of taskNames) {
    if (!name.endsWith(".md") || name.startsWith("_")) continue
    const id = name.slice(0, -3)
    const text = await readFile(store.file("tasks", name), "utf8")
    const ref = briefSessionOf(text)
    const folder = (ref && briefKeys.get(ref)) || UNBOUND_FOLDER
    folderOf.set(id, folder)
    await renameIfPresent(store.file("tasks", name), folderPath(store, folder, "tasks", name), moved)
    await writeIndex(store, id, folder)
  }

  for (const kind of ["reports", "worktrees", "briefs"] as const) {
    const names = await readdir(store.file(kind)).catch(() => [] as string[])
    for (const name of names) {
      if (name.startsWith("_")) continue
      const id = ownerOf(kind, name, folderOf)
      const folder = (id && folderOf.get(id)) || UNBOUND_FOLDER
      await renameIfPresent(store.file(kind, name), folderPath(store, folder, kind, name), moved)
    }
  }

  for (const kind of FLAT_KINDS) {
    const dir = store.file(kind)
    const left = await readdir(dir).catch(() => undefined)
    if (left && left.length === 0) await rm(dir, { recursive: true, force: true })
    else if (left?.length) notes.push(`${store.stateDir}/${kind}/ still holds ${left.join(", ")}; left in place`)
  }

  await writeLayout(store)
  notes.push(...(await repairIndex(store)))
  if (await flatLayoutPresent(store)) notes.push(`${store.stateDir}/ ${FLAT_LAYOUT_MESSAGE}`)
  return { migrated: true, moved, notes }
}

function ownerOf(kind: (typeof FLAT_KINDS)[number], name: string, known: Map<string, string>) {
  if (kind === "worktrees") return name.endsWith(".json") ? name.slice(0, -5) : undefined
  if (!name.endsWith(".md")) return undefined
  const stem = name.slice(0, -3)
  if (kind !== "reports") return stem
  if (known.has(stem)) return stem
  const axis = /^(.*)-(?:standards|spec|pr)$/.exec(stem)?.[1]
  return axis && known.has(axis) ? axis : stem
}

async function writeLayout(store: Store) {
  await mkdir(store.file(), { recursive: true })
  await writeFile(layoutFile(store), `${JSON.stringify({ version: LAYOUT_VERSION }, null, 2)}\n`)
}

export function stateMigrateTool(store: Store) {
  return {
    name: "state_migrate",
    description: renderTemplate("tools/state-migrate.md", { stateDir: store.stateDir }),
    input: { type: "object", properties: {}, additionalProperties: false },
    options: { codemode: false },
    execute: async () => {
      const result = await migrateLayout(store)
      return { content: formatMigrate(store, result), metadata: { migrated: result.migrated, moved: result.moved.length } }
    },
  }
}

export function formatMigrate(store: Store, result: MigrateResult) {
  if (!result.migrated) {
    return [
      `${store.stateDir}/ is already on the folder layout.`,
      result.notes.length ? result.notes.join("\n") : "Index checked; nothing to move.",
    ].join("\n")
  }
  return [
    `Moved ${result.moved.length} file(s) in ${store.stateDir}/ into one folder per session brief.`,
    ...result.moved,
    ...result.notes,
    "Task tools can read the store again.",
  ].join("\n")
}

/** Used by /chief-init so a new install, and an install that still has the flat layout, end on the folder layout. */
export async function migrateOnInit(store: Store) {
  return migrateLayout(store)
}

