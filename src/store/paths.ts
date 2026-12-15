import { parseTaskId, type TaskId } from "./identifiers.ts"
import { listOptional, readOptional } from "./optional.ts"
import { existsSync, mkdirSync, readdirSync } from "node:fs"
import { mkdir, readFile, realpath, rm, stat } from "node:fs/promises"
import { writeAtomic } from "./atomic.ts"
import {
  SQLITE_KINDS,
  dbAll,
  dbEntries,
  dbInsertIgnore,
  dbListLocks,
  dbLoad,
  dbRemove,
  dbSave,
  isSqliteKind,
  migrateJsonKinds,
  openChiefDb,
  withDbLock,
  type ChiefDb,
} from "./db.ts"
import path from "node:path"
import { repoRoots, type Config } from "../config/resolve.ts"

import { runFile as run } from "./exec.ts"

export const exists = (p: string) => stat(p).then(() => true, () => false)
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
export const isTaskId = (id: string): id is TaskId => parseTaskId(id) !== undefined
// Cap for derived ids so branch names, worktree folders and wiki lines stay readable.
export const TASK_ID_MAX = 48
export const real = (p: string) => realpath(p).catch(() => path.resolve(p))
export const inside = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}
export const covers = (parent: string, child: string) => parent === child || inside(parent, child)

// Lowercase hyphenated slug for human-readable task ids. Empty input becomes "".
export function slugify(text: string) {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-")
}

function fitId(value: string, maxLen: number) {
  let out = value.slice(0, maxLen).replace(/-+$/g, "")
  if (!out || !/^[A-Za-z0-9]/.test(out)) out = "task"
  if (!isTaskId(out)) out = `t-${out}`.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, maxLen).replace(/-+$/g, "") || "task"
  return out
}

// Stable readable id from a title, optionally prefixed with a work-item key. Collision-safe via -2, -3, …
// Existing opaque ids (T-12 and the like) stay valid; this only allocates new ones.
export function deriveTaskId(input: {
  title: string
  workItem?: string
  taken?: ReadonlySet<string> | readonly string[]
  maxLen?: number
}) {
  const maxLen = input.maxLen ?? TASK_ID_MAX
  const taken = input.taken instanceof Set ? input.taken : new Set(input.taken ?? [])
  const work = input.workItem ? slugify(input.workItem) : ""
  let body = slugify(input.title) || "task"
  let base = work ? `${work}-${body}` : body
  if (!/^[A-Za-z0-9]/.test(base)) base = `t-${base}`
  base = fitId(base, maxLen)
  if (!taken.has(base)) return base
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`
    const candidate = fitId(base, maxLen - suffix.length) + suffix
    if (!taken.has(candidate) && isTaskId(candidate)) return candidate
  }
  throw new Error("Could not allocate a free task id.")
}

// A path shown to the user, relative to the home repo when that stays readable.
export function fromHome(home: string, target: string) {
  const rel = path.relative(home, target)
  if (!rel) return "the home repo"
  return rel.split(path.sep).join("/")
}

// Runs git in a directory and returns its trimmed output. Fails with git's own message.
export async function git(cwd: string, ...args: string[]) {
  try {
    return (await run("git", ["-C", cwd, ...args])).stdout.trim()
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim() || String(error)
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${detail}`)
  }
}

// The home repo for a plugin instance. A session moved into a sub-repo worktree gets its own instance,
// whose location is the worktree; the home repo is then the directory above the sub-repo root.
export async function findHome(location: string, cfg: Config) {
  const here = await real(location)
  if (cfg.home) return { here, home: await real(path.resolve(here, cfg.home)) }
  // task_worktree writes this into the worktree's git dir when the worktree sits outside the home repo.
  const gitdir = await git(here, "rev-parse", "--absolute-git-dir").catch(() => "")
  if (gitdir) {
    const marked = (await readFile(path.join(gitdir, "chief-home"), "utf8").catch(() => "")).trim()
    if (marked) return { here, home: await real(marked) }
  }
  const roots = repoRoots(cfg)
  for (let dir = path.dirname(here); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (!roots.some((root) => covers(path.resolve(dir, root), here))) continue
    for (const marker of ["opencode.jsonc", "opencode.json", ".opencode"])
      if (await exists(path.join(dir, marker))) return { here, home: dir }
  }
  const outside = roots.some((root) => path.isAbsolute(root) && covers(root, here))
  return { here, home: outside ? undefined : here }
}

export type Store = ReturnType<typeof openStore>

// Pick the working-state folder. An explicit stateDir wins; otherwise keep legacy `state/` when present.
export async function resolveStateDir(home: string, cfg: Pick<Config, "stateDir">): Promise<string> {
  const given = (cfg.stateDir ?? "").trim().replace(/\\/g, "/").replace(/\/$/, "")
  if (given) return given
  if (await exists(path.join(home, "state"))) return "state"
  return ".chief"
}

// The plugin's working files, all under <home>/<stateDir>.
// Machine JSON kinds (events, runs, closures, …) live in chief.sqlite; markdown stays on disk.
// Construction is lazy: building a store for a plan or path lookup does not create the state folder.
export function openStore(home: string, stateDir = ".chief", historyDays = 0) {
  const root = stateDir.trim().replace(/\\/g, "/").replace(/\/$/, "") || ".chief"
  const file = (...parts: string[]) => path.join(home, root, ...parts)
  let db: ChiefDb | undefined
  let migrated: Promise<void> | undefined
  const dbPath = () => file("chief.sqlite")
  const legacyJsonPending = () =>
    SQLITE_KINDS.some((kind) => {
      try {
        return readdirSync(file(kind)).some((name) => name.endsWith(".json") && !name.startsWith("."))
      } catch {
        return false
      }
    })
  /** Open the database. Reads skip creation when nothing exists yet so plan/doctor stay write-free. */
  const ensureDb = (create: boolean) => {
    if (db) return { db, ready: migrated! }
    if (!create && !existsSync(dbPath()) && !legacyJsonPending()) return undefined
    mkdirSync(file(), { recursive: true })
    db = openChiefDb(dbPath())
    const attempt = migrateJsonKinds(db, file)
    migrated = attempt
    // A failed import must not stay cached: the next call retries (the insert is idempotent).
    attempt.catch(() => {
      if (migrated === attempt) migrated = undefined
      if (db) {
        try { db.close() } catch {}
        db = undefined
      }
    })
    return { db, ready: attempt }
  }
  const awaitDb = async (create: boolean) => {
    const opened = ensureDb(create)
    if (!opened) return undefined
    await opened.ready
    return opened.db
  }
  return {
    home,
    stateDir: root,
    historyDays,
    file,
    get db() {
      return ensureDb(true)!.db
    },
    /** Resolves when any one-time JSON → SQLite import has finished. Idle until the first write or an existing DB. */
    get ready() {
      return ensureDb(true)!.ready
    },
    async load<T>(kind: string, task: string) {
      if (isSqliteKind(kind)) {
        const opened = await awaitDb(false)
        return opened ? dbLoad<T>(opened, kind, task) : undefined
      }
      return readOptional(file(kind, `${task}.json`)).then((text) =>
        text === undefined ? undefined : JSON.parse(text) as T)
    },
    async all<T>(kind: string) {
      if (isSqliteKind(kind)) {
        const opened = await awaitDb(false)
        return opened ? dbAll<T>(opened, kind) : []
      }
      const names = await listOptional(file(kind))
      const found = await Promise.all(names.filter((n) => n.endsWith(".json")).map((n) =>
        readFile(file(kind, n), "utf8").then((text) => JSON.parse(text) as T)))
      return found
    },
    async entries<T>(kind: string) {
      if (isSqliteKind(kind)) {
        const opened = await awaitDb(false)
        return opened ? dbEntries<T>(opened, kind) : []
      }
      const names = await listOptional(file(kind))
      const found: { id: string; value: T }[] = []
      for (const name of names.filter((n) => n.endsWith(".json"))) {
        const text = await readFile(file(kind, name), "utf8")
        found.push({ id: name.slice(0, -5), value: JSON.parse(text) as T })
      }
      return found
    },
    async remove(kind: string, task: string) {
      if (isSqliteKind(kind)) {
        const opened = await awaitDb(false)
        if (opened) dbRemove(opened, kind, task)
        return
      }
      await rm(file(kind, `${task}.json`), { force: true })
    },
    async save(kind: string, task: string, value: unknown) {
      if (isSqliteKind(kind)) {
        dbSave((await awaitDb(true))!, kind, task, value)
        return
      }
      await mkdir(file(kind), { recursive: true })
      await writeAtomic(file(kind, `${task}.json`), JSON.stringify(value, null, 2) + "\n")
    },
    async saveUnlessExists(kind: string, task: string, value: unknown) {
      if (!isSqliteKind(kind)) {
        throw new Error(`saveUnlessExists is only for SQLite kinds, not ${kind}`)
      }
      return dbInsertIgnore((await awaitDb(true))!, kind, task, value)
    },
    async withLock<T>(name: string, kind: string, write: () => Promise<T>) {
      return withDbLock((await awaitDb(true))!, name, kind, write)
    },
    async listLocks() {
      const opened = await awaitDb(false)
      return opened ? dbListLocks(opened) : []
    },
  }
}

// Ids already used in the store: the index, every session and archive folder, and any flat folder still present.
export async function takenTaskIds(store: Store) {
  const taken = new Set<string>()
  const add = (names: string[]) => {
    for (const name of names) {
      if (name.startsWith("_") || name.startsWith(".")) continue
      if (name.endsWith(".md")) {
        const stem = name.slice(0, -3)
        taken.add(stem)
        taken.add(stem.replace(/-(?:standards|spec|pr)$/, ""))
      }
      else if (name.endsWith(".json")) taken.add(name.slice(0, -5))
      else taken.add(name)
    }
  }
  add(await listOptional(store.file("index")).catch(() => [] as string[]))
  for (const root of ["sessions", "archive"] as const) {
    const folders = await listOptional(store.file(root)).catch(() => [] as string[])
    for (const folder of folders) {
      if (folder.startsWith(".") || (root === "sessions" && folder.startsWith("_") && folder !== "_unbound")) continue
      for (const kind of ["tasks", "briefs", "reports", "worktrees"] as const) {
        add(await listOptional(store.file(root, folder, kind)).catch(() => [] as string[]))
      }
    }
  }
  for (const kind of ["tasks", "briefs", "reports", "worktrees"] as const) {
    add(await listOptional(store.file(kind)).catch(() => [] as string[]))
  }
  return taken
}
