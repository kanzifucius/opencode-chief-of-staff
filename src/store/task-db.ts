import { createHash, randomUUID } from "node:crypto"
import type { ChiefDb } from "./db.ts"
import { dimensions, displayStatus } from "../policy/task-lifecycle.ts"
import { isFindings, isInstallStatus, isModelMatch, isPrStatus, isStatus, namedSeam, seamsEmpty,
  type NamedSeam, type Seams, type TaskFile, type TaskStatus } from "./task-domain.ts"
import { spendOf } from "./cost.ts"
import { verdicts } from "./task-types.ts"
import type { Worktree } from "./worktrees.ts"

/**
 * Task state lives in the `tasks` table of chief.sqlite. Markdown task files are a view
 * written from these rows; they are never read back for state. Free text such as the title,
 * Done when and AC is stored as data and cannot change any other column.
 */

type Kind = "text" | "int" | "bool" | "json"
type Column = readonly [key: keyof TaskFile & string, column: string, kind: Kind]

const COLUMNS: readonly Column[] = [
  ["status", "status", "text"],
  ["execution", "execution", "text"],
  ["assurance", "assurance", "text"],
  ["intervention", "intervention", "text"],
  ["repo", "repo", "text"],
  ["worktree", "worktree", "text"],
  ["branch", "branch", "text"],
  ["base", "base", "text"],
  ["baseCommit", "base_commit", "text"],
  ["session", "session", "text"],
  ["sessionKey", "session_key", "text"],
  ["doneWhen", "done_when", "text"],
  ["ac", "ac", "text"],
  ["blockedBy", "blocked_by", "json"],
  ["label", "label", "text"],
  ["review", "review", "text"],
  ["reviewRevision", "review_revision", "text"],
  ["standardsRevision", "standards_revision", "text"],
  ["specRevision", "spec_revision", "text"],
  ["reviewStale", "review_stale", "bool"],
  ["reviewSkipped", "review_skipped", "text"],
  ["reviewSkippedAt", "review_skipped_at", "text"],
  ["reviewStandards", "review_standards", "text"],
  ["reviewStandardsSession", "review_standards_session", "text"],
  ["reviewSpecSession", "review_spec_session", "text"],
  ["reviewSpec", "review_spec", "text"],
  ["tier", "tier", "text"],
  ["model", "model", "text"],
  ["modelActual", "model_actual", "text"],
  ["modelResolved", "model_resolved", "text"],
  ["modelMatch", "model_match", "text"],
  ["agent", "agent", "text"],
  ["corrected", "corrected", "text"],
  ["routeProfile", "route_profile", "text"],
  ["profileAdvanced", "profile_advanced", "bool"],
  ["findings", "findings", "text"],
  ["completionRuns", "completion_runs", "json"],
  ["reviewFindings", "review_findings", "json"],
  ["verify", "verify", "text"],
  ["verifyDetail", "verify_detail", "text"],
  ["kind", "kind", "text"],
  ["seams", "seams", "json"],
  ["spend", "spend", "json"],
  ["install", "install", "text"],
  ["installCommand", "install_command", "text"],
  ["installDetail", "install_detail", "text"],
  ["prUrl", "pr_url", "text"],
  ["prNumber", "pr_number", "int"],
  ["prDraft", "pr_draft", "bool"],
  ["prAt", "pr_at", "text"],
  ["branchPushed", "branch_pushed", "bool"],
  ["prStatus", "pr_status", "text"],
  ["title", "title", "text"],
  ["updated", "updated", "text"],
]

const SQL_TYPE: Record<Kind, string> = { text: "TEXT", int: "INTEGER", bool: "INTEGER", json: "TEXT" }

export function taskTablesSql() {
  const columns = COLUMNS.map(([, column, kind]) => `${column} ${SQL_TYPE[kind]}`)
  return `
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY NOT NULL,
      gen TEXT NOT NULL,
      rev INTEGER NOT NULL,
      ${columns.join(",\n      ")}
    );
    CREATE INDEX IF NOT EXISTS tasks_session_key ON tasks (session_key);
    CREATE TABLE IF NOT EXISTS worktrees (
      task TEXT PRIMARY KEY NOT NULL,
      repo TEXT,
      clone TEXT,
      path TEXT,
      branch TEXT,
      base TEXT,
      base_commit TEXT,
      created INTEGER,
      backend TEXT,
      at TEXT
    );
  `
}

/** Add any column an older database lacks. Additive only; existing rows keep their values. */
export function migrateTaskColumns(db: ChiefDb) {
  const have = new Set((db.prepare("PRAGMA table_info(tasks)").all() as Row[]).map((row) => String(row.name)))
  for (const [, column, kind] of COLUMNS)
    if (!have.has(column)) db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${SQL_TYPE[kind]}`)
}

const blank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && value.trim() === "")
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : undefined
const verdict = (value: unknown) => typeof value === "string" ? oneOf(value, verdicts) ?? "inconclusive" : undefined
const text = (value: unknown) => blank(value) ? undefined : String(value).trim()

/** Drop blanks, unknown enum values and duplicate edges so what is stored is what the gates see. */
export function normalizeTask(file: TaskFile): TaskFile {
  const status: TaskStatus = isStatus(file.status) ? file.status : "queued"
  const review = file.review === "finished" ? "finished" : undefined
  const state = dimensions({ ...file, status, review })
  const blockedBy = [...new Set((file.blockedBy ?? []).map((id) => String(id).trim()).filter(Boolean))]
  const seams = normalizeSeams(file.seams)
  const next: TaskFile = {
    task: file.task,
    ...state,
    status: displayStatus(state),
    repo: text(file.repo),
    worktree: text(file.worktree),
    branch: text(file.branch),
    base: text(file.base),
    baseCommit: text(file.baseCommit),
    session: text(file.session),
    sessionKey: text(file.sessionKey),
    doneWhen: text(file.doneWhen),
    ac: text(file.ac),
    blockedBy: blockedBy.length ? blockedBy : undefined,
    label: text(file.label),
    review,
    reviewRevision: text(file.reviewRevision),
    standardsRevision: text(file.standardsRevision),
    specRevision: text(file.specRevision),
    reviewStale: file.reviewStale ? true : undefined,
    reviewSkipped: text(file.reviewSkipped),
    reviewSkippedAt: text(file.reviewSkipped) ? text(file.reviewSkippedAt) : undefined,
    reviewStandards: verdict(file.reviewStandards),
    reviewStandardsSession: text(file.reviewStandardsSession),
    reviewSpecSession: text(file.reviewSpecSession),
    reviewSpec: verdict(file.reviewSpec),
    tier: text(file.tier),
    model: text(file.model),
    modelActual: text(file.modelActual),
    modelResolved: text(file.modelResolved),
    modelMatch: file.modelMatch && isModelMatch(file.modelMatch) ? file.modelMatch : undefined,
    agent: text(file.agent),
    corrected: text(file.corrected),
    routeProfile: text(file.routeProfile),
    profileAdvanced: file.profileAdvanced ? true : undefined,
    completionRuns: file.completionRuns,
    reviewFindings: file.reviewFindings?.length ? file.reviewFindings : undefined,
    findings: file.findings && isFindings(file.findings) ? file.findings : undefined,
    verify: file.verify === "pass" || file.verify === "fail" ? file.verify : undefined,
    verifyDetail: text(file.verifyDetail),
    kind: file.kind === "bug" ? "bug" : undefined,
    seams,
    spend: file.spend ? spendOf(file.spend) : undefined,
    install: file.install && isInstallStatus(file.install) ? file.install : undefined,
    installCommand: text(file.installCommand),
    installDetail: text(file.installDetail),
    prUrl: text(file.prUrl),
    prNumber: typeof file.prNumber === "number" && Number.isInteger(file.prNumber) ? file.prNumber : undefined,
    prDraft: typeof file.prDraft === "boolean" ? file.prDraft : undefined,
    prAt: text(file.prAt),
    branchPushed: file.branchPushed ? true : undefined,
    prStatus: file.prStatus && isPrStatus(file.prStatus) ? file.prStatus : undefined,
    title: text(file.title),
    updated: file.updated,
  }
  return next
}

export const taskSnapshot = normalizeTask

function normalizeSeams(seams: Seams | undefined): Seams | undefined {
  if (seams === undefined || seamsEmpty(seams)) return undefined
  if (typeof seams === "string") return seams.trim()
  const named = seams.map(namedSeam).filter((seam): seam is NamedSeam => seam !== undefined)
  return named.length ? named : undefined
}

function toSql(value: unknown, kind: Kind) {
  if (value === undefined || value === null) return null
  if (kind === "json") return JSON.stringify(value)
  if (kind === "bool") return value ? 1 : 0
  return value as string | number
}

function fromSql(value: unknown, kind: Kind) {
  if (value === null || value === undefined) return undefined
  if (kind === "json") {
    try {
      return JSON.parse(String(value)) as unknown
    } catch {
      return undefined
    }
  }
  if (kind === "bool") return Number(value) === 1
  if (kind === "int") return Number(value)
  return String(value)
}

type Row = Record<string, unknown>

function fileOf(row: Row): TaskFile {
  const file: Record<string, unknown> = { task: row.id }
  for (const [key, column, kind] of COLUMNS) {
    const value = fromSql(row[column], kind)
    if (value !== undefined) file[key] = value
  }
  return file as unknown as TaskFile
}

export type StoredTask = { file: TaskFile; gen: string; rev: number }

function stored(row: Row | undefined): StoredTask | undefined {
  if (!row) return undefined
  return { file: fileOf(row), gen: String(row.gen), rev: Number(row.rev) }
}

export function dbGetTask(db: ChiefDb, id: string): StoredTask | undefined {
  return stored(db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Row | undefined)
}

export function dbListTasks(db: ChiefDb): TaskFile[] {
  return (db.prepare("SELECT * FROM tasks ORDER BY id").all() as Row[]).map(fileOf)
}

const updateSql = `UPDATE tasks SET rev = rev + 1, ${COLUMNS.map(([, column]) => `${column} = ?`).join(", ")}
  WHERE id = ? AND rev = ?`

const values = (file: TaskFile) =>
  COLUMNS.map(([key, , kind]) => toSql((file as Record<string, unknown>)[key], kind))

/** Insert a new task. Returns false when the id is already taken. */
export function dbInsertTask(db: ChiefDb, file: TaskFile): boolean {
  const result = db.prepare(`INSERT OR IGNORE INTO tasks (id, gen, rev, ${COLUMNS.map(([, column]) => column).join(", ")})
    VALUES (?, ?, 1, ${COLUMNS.map(() => "?").join(", ")})`).run(file.task, randomUUID(), ...values(file))
  return result.changes > 0
}

/** Write the task only when nobody else has since moved `rev`. Returns false on a lost race. */
export function dbUpdateTask(db: ChiefDb, file: TaskFile, rev: number): boolean {
  return db.prepare(updateSql).run(...values(file), file.task, rev).changes > 0
}

export function dbDeleteTask(db: ChiefDb, id: string) {
  db.prepare("DELETE FROM tasks WHERE id = ?").run(id)
  db.prepare("DELETE FROM worktrees WHERE task = ?").run(id)
}

/**
 * Identity of one task generation. `gen` is new whenever the id is recreated; the revision moves with
 * the row's content, so a retry of an interrupted close sees the same key only while nothing changed.
 */
export function dbTaskGeneration(db: ChiefDb, id: string) {
  const row = dbGetTask(db, id)
  if (!row) throw new Error(`${id} does not exist.`)
  const revision = createHash("sha256").update(JSON.stringify(row.file)).digest("hex")
  const key = createHash("sha256").update(`${id}:${row.gen}:${revision}`).digest("hex")
  return { key, revision }
}

export function dbGetWorktree(db: ChiefDb, task: string): Worktree | undefined {
  return worktreeOf(db.prepare("SELECT * FROM worktrees WHERE task = ?").get(task) as Row | undefined)
}

export function dbListWorktrees(db: ChiefDb): Worktree[] {
  return (db.prepare("SELECT * FROM worktrees ORDER BY task").all() as Row[]).map((row) => worktreeOf(row)!)
}

export function dbSaveWorktree(db: ChiefDb, task: string, record: Worktree) {
  db.prepare(`INSERT INTO worktrees (task, repo, clone, path, branch, base, base_commit, created, backend, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task) DO UPDATE SET repo = excluded.repo, clone = excluded.clone, path = excluded.path,
      branch = excluded.branch, base = excluded.base, base_commit = excluded.base_commit,
      created = excluded.created, backend = excluded.backend, at = excluded.at`)
    .run(task, record.repo ?? null, record.clone ?? null, record.path ?? null, record.branch ?? null, record.base ?? null,
      record.baseCommit ?? null, record.created ? 1 : 0, record.backend ?? null, record.at ?? null)
}

export function dbRemoveWorktree(db: ChiefDb, task: string) {
  db.prepare("DELETE FROM worktrees WHERE task = ?").run(task)
}

function worktreeOf(row: Row | undefined): Worktree | undefined {
  if (!row) return undefined
  const record = { task: String(row.task), created: Number(row.created) === 1 } as Worktree
  for (const key of ["repo", "clone", "path", "branch", "at"] as const) if (row[key] !== null) record[key] = String(row[key])
  if (row.base !== null) record.base = String(row.base)
  if (row.base_commit !== null) record.baseCommit = String(row.base_commit)
  if (row.backend !== null) record.backend = row.backend as Worktree["backend"]
  return record
}
