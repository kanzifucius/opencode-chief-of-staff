import type { ChiefDb } from "./db.ts"
import type { Seams } from "./task-types.ts"

/**
 * Session state lives in the `sessions` table of chief.sqlite: file key, slug, attached chat ids, status,
 * grill mark, decisions, the spec gate, the ticket draft, the retro line and the checklist ledger.
 * spec.md is a human-readable view written from this row. State is never parsed back from it.
 */

export type SessionDocStatus = "open" | "closed"
export type GrillMark = "confirmed" | "skipped"

export type DocDecision = { n: number; question: string; answer: string; date: string }

export type SessionTaskEntry = {
  id: string
  title: string
  open: boolean
  // Optional lines nested under the checklist item (Done when / AC / status).
  doneWhen?: string
  ac?: string
  seams?: Seams
  status?: string
  blockedBy?: string[]
}

export type TicketDraft = {
  id: string
  title: string
  whatToBuild: string
  blockedBy: string[]
  ac: string
  doneWhen: string
  // Task id once the ticket is open, empty while it is a draft.
  task: string
}

export type TicketList = { approved: boolean; tickets: TicketDraft[] }

export type SessionRow = {
  session: string
  slug?: string
  chats: string[]
  title: string
  status: SessionDocStatus
  grill?: GrillMark
  grillReason?: string
  decisions: DocDecision[]
  checklist: SessionTaskEntry[]
  tickets?: TicketList
  // Set by spec_write once a spec with a seam exists. The ticket and second-task gates read this.
  specSeam: boolean
  retro?: string
  updated: string
}

export function sessionTablesSql() {
  return `
    CREATE TABLE IF NOT EXISTS sessions (
      session TEXT PRIMARY KEY NOT NULL,
      slug TEXT,
      chats TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      grill TEXT,
      grill_reason TEXT,
      decisions TEXT NOT NULL,
      checklist TEXT NOT NULL,
      tickets TEXT,
      spec_seam INTEGER NOT NULL,
      retro TEXT,
      updated TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_pointers (
      chat TEXT PRIMARY KEY NOT NULL,
      session TEXT NOT NULL
    );
  `
}

type Row = Record<string, unknown>

function json<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

const optional = (value: unknown) => (value === null || value === undefined || value === "" ? undefined : String(value))

function rowOf(row: Row): SessionRow {
  const grill = optional(row.grill)
  return {
    session: String(row.session),
    slug: optional(row.slug),
    chats: json<string[]>(row.chats, []),
    title: String(row.title),
    status: row.status === "closed" ? "closed" : "open",
    grill: grill === "confirmed" || grill === "skipped" ? grill : undefined,
    grillReason: optional(row.grill_reason),
    decisions: json<DocDecision[]>(row.decisions, []),
    checklist: json<SessionTaskEntry[]>(row.checklist, []),
    tickets: row.tickets === null || row.tickets === undefined ? undefined : json<TicketList | undefined>(row.tickets, undefined),
    specSeam: Number(row.spec_seam) === 1,
    retro: optional(row.retro),
    updated: String(row.updated),
  }
}

export function dbGetSession(db: ChiefDb, session: string): SessionRow | undefined {
  const row = db.prepare("SELECT * FROM sessions WHERE session = ?").get(session) as Row | undefined
  return row ? rowOf(row) : undefined
}

export function dbListSessions(db: ChiefDb): SessionRow[] {
  return (db.prepare("SELECT * FROM sessions ORDER BY session").all() as Row[]).map(rowOf)
}

export function dbSaveSession(db: ChiefDb, row: SessionRow) {
  db.prepare(`INSERT INTO sessions (session, slug, chats, title, status, grill, grill_reason, decisions, checklist,
      tickets, spec_seam, retro, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session) DO UPDATE SET slug = excluded.slug, chats = excluded.chats, title = excluded.title,
      status = excluded.status, grill = excluded.grill, grill_reason = excluded.grill_reason,
      decisions = excluded.decisions, checklist = excluded.checklist, tickets = excluded.tickets,
      spec_seam = excluded.spec_seam, retro = excluded.retro, updated = excluded.updated`)
    .run(row.session, row.slug ?? null, JSON.stringify(row.chats), row.title, row.status, row.grill ?? null,
      row.grillReason ?? null, JSON.stringify(row.decisions), JSON.stringify(row.checklist),
      row.tickets ? JSON.stringify(row.tickets) : null, row.specSeam ? 1 : 0, row.retro ?? null, row.updated)
}

/** A ref is a file key or a slug. A chat id resolves only through its pointer (see dbGetPointer). */
export function sessionMatches(row: Pick<SessionRow, "session" | "slug">, ref: string) {
  return row.session === ref || row.slug === ref
}

/** The session file key a chat currently points at. */
export function dbGetPointer(db: ChiefDb, chat: string): string | undefined {
  const row = db.prepare("SELECT session FROM session_pointers WHERE chat = ?").get(chat) as Row | undefined
  return row ? String(row.session) : undefined
}

export function dbSetPointer(db: ChiefDb, chat: string, session: string) {
  db.prepare(`INSERT INTO session_pointers (chat, session) VALUES (?, ?)
    ON CONFLICT(chat) DO UPDATE SET session = excluded.session`).run(chat, session)
}

/** Chats whose pointer names this session. */
export function dbChatsOf(db: ChiefDb, session: string): string[] {
  return (db.prepare("SELECT chat FROM session_pointers WHERE session = ? ORDER BY chat").all(session) as Row[]).map((row) => String(row.chat))
}

/**
 * Older stores listed attached chat ids on the session row. Move each to a pointer (the open session updated
 * last wins for a chat) and empty the stored list, so chat ids are no longer session lookup keys.
 */
export function migrateChatPointers(db: ChiefDb) {
  const rows = (db.prepare("SELECT * FROM sessions WHERE chats <> '[]'").all() as Row[]).map(rowOf)
  if (!rows.length) return
  rows.sort((a, b) => Number(a.status === "open") - Number(b.status === "open") || a.updated.localeCompare(b.updated) || a.session.localeCompare(b.session))
  for (const row of rows) {
    for (const chat of row.chats) if (chat !== row.session) dbSetPointer(db, chat, row.session)
    db.prepare("UPDATE sessions SET chats = '[]' WHERE session = ?").run(row.session)
  }
}
