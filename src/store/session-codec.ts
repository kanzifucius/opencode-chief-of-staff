import { parseDocId, parseSessionId, type DocId, type SessionId } from "./identifiers.ts"
import { readOptional } from "./optional.ts"
import { mkdir } from "node:fs/promises"
import { writeAtomic } from "./atomic.ts"
import { exists, type Store } from "./paths.ts"
import {
  specFile,
} from "./layout.ts"
import { formatSeams, loadTask, type TaskFile } from "./tasks.ts"
import { stripDoneWhenPrefix } from "../policy/doc.ts"
import { readTemplate } from "../templates.ts"
import {
  dbChatsOf, dbGetPointer, dbGetSession, dbListSessions, dbSaveSession, sessionMatches,
  type DocDecision, type GrillMark, type SessionDocStatus, type SessionRow, type SessionTaskEntry, type TicketList,
} from "./session-db.ts"

export type { DocDecision, GrillMark, SessionDocStatus, SessionTaskEntry, TicketDraft, TicketList } from "./session-db.ts"

// One durable session document, written to sessions/<key>/spec.md as a readable view. Session state
// (key, slug, chat ids, status, grill mark, decisions, spec gate, ticket draft, retro, checklist ledger)
// lives in the `sessions` table of chief.sqlite (session-db.ts) and is never parsed back from the file.
// The body holds Problem, Solution, Decisions, Terms and the generated checklist. The file key (`session`)
// is either a human slug (preferred for multi-chat work) or the first OpenCode session id. Several chief
// chats may attach through `sessions`; task rows point at the file key through session_key.

export type SessionDoc = {
  // Canonical file key under sessions/<session>.md (slug when set on create, else first OpenCode id).
  session: string
  // Optional durable human id. When set on create, the file is named after the slug.
  slug?: string
  // OpenCode chief session ids attached to this session (may span multiple chats).
  sessions: string[]
  title: string
  status: SessionDocStatus
  updated: string
  problem?: string
  solution?: string
  grill?: GrillMark
  grillReason?: string
  decisions: DocDecision[]
  tasks: SessionTaskEntry[]
  tickets?: TicketList
  specSeam: boolean
  retro?: string
  // The readable view. Problem and Solution are content, read from it; no state is.
  body: string
}

const GRILL_MARKS: readonly GrillMark[] = ["confirmed", "skipped"]
export const isGrillMark = (value: string): value is GrillMark =>
  (GRILL_MARKS as readonly string[]).includes(value)

export function isSessionId(id: string): id is SessionId {
  return parseSessionId(id) !== undefined
}

// Human slug for a durable doc: lowercase letters, digits, and hyphens (e.g. ope-sprint-14).
export function isDocSlug(id: string): id is DocId {
  return parseDocId(id) !== undefined
}

export const SESSION_DOC_TEMPLATE = readTemplate("init/session-spec.md")

/** Delimiters for the generated checklist. Hand-written doc content outside this block is preserved. */
export const TASKS_BEGIN = "<!-- chief:tasks:begin -->"
export const TASKS_END = "<!-- chief:tasks:end -->"

/** Text under `## name`, stopping at the next `## ` heading. Empty when the section is missing. */
export function sectionOf(body: string, name: string): string {
  const start = new RegExp(`^##\\s+${name}\\s*$`, "im").exec(body)
  if (!start || start.index === undefined) return ""
  const after = body.slice(start.index + start[0].length)
  const next = /^##\s+/m.exec(after)
  return (next ? after.slice(0, next.index) : after).trim()
}

/** Replace the text under `## name`, or insert the section before ## Tasks (else at the end). */
export function applySection(body: string, name: string, text: string): string {
  const block = `## ${name}\n${text.trim()}\n\n`
  const start = new RegExp(`^##\\s+${name}\\s*$`, "im").exec(body)
  if (start && start.index !== undefined) {
    const after = body.slice(start.index + start[0].length)
    const next = /^##\s+/m.exec(after)
    const rest = next ? after.slice(next.index) : ""
    return `${body.slice(0, start.index)}${block}${rest}`.replace(/\n{3,}/g, "\n\n")
  }
  const tasks = /^##\s+Tasks\s*$/im.exec(body)
  if (tasks && tasks.index !== undefined) {
    return `${body.slice(0, tasks.index).trimEnd()}\n\n${block}${body.slice(tasks.index)}`
  }
  const trimmed = body.trimEnd()
  return `${trimmed}${trimmed ? "\n\n" : ""}${block}`
}

export function renderDecisionLine(decision: DocDecision) {
  return `D${decision.n}: ${decision.question}. ${decision.answer}. ${decision.date}.`
}

export function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim()
}

/** Append one decision line. Creates ## Decisions before ## Tasks when the section is missing. */
export function applyDecisionLine(body: string, line: string): string {
  const start = /^##\s+Decisions\s*$/im.exec(body)
  if (start && start.index !== undefined) {
    const afterStart = start.index + start[0].length
    const after = body.slice(afterStart)
    const next = /^##\s+/m.exec(after)
    const section = (next ? after.slice(0, next.index) : after).replace(/^\n+/, "").replace(/\n+$/, "")
    const rest = next ? after.slice(next.index) : ""
    const kept = section ? `${section}\n${line}` : line
    return `${body.slice(0, afterStart)}\n${kept}\n\n${rest}`.replace(/\n{3,}/g, "\n\n")
  }
  const tasks = /^##\s+Tasks\s*$/im.exec(body)
  const block = `## Decisions\n${line}\n\n`
  if (tasks && tasks.index !== undefined) {
    return `${body.slice(0, tasks.index).trimEnd()}\n\n${block}${body.slice(tasks.index)}`
  }
  const trimmed = body.trimEnd()
  return `${trimmed}${trimmed ? "\n\n" : ""}${block}`
}

export function renderTaskEntry(entry: SessionTaskEntry) {
  const mark = entry.open ? " " : "x"
  const lines = [`- [${mark}] \`${entry.id}\` — ${entry.title}`]
  if (entry.doneWhen) lines.push(`  Done when: ${stripDoneWhenPrefix(entry.doneWhen)}`)
  if (entry.ac) lines.push(`  AC: ${entry.ac}`)
  const seams = formatSeams(entry.seams)
  if (seams) lines.push(`  Seams: ${seams}`)
  if (entry.status) lines.push(`  status: ${entry.status}`)
  if (entry.blockedBy?.length) lines.push(`  blocked by: ${entry.blockedBy.join(", ")}`)
  return lines.join("\n")
}

export function renderTasksBlock(entries: SessionTaskEntry[]) {
  const lines = [
    "## Tasks",
    TASKS_BEGIN,
    ...entries.map(renderTaskEntry),
    TASKS_END,
    "",
  ]
  return lines.join("\n")
}

/**
 * Replace or insert the generated ## Tasks block. Preserves hand-written content outside it.
 */
export function applyTasksBlock(
  body: string,
  entries: SessionTaskEntry[],
): { body: string } {
  const block = renderTasksBlock(entries).trimEnd() + "\n"
  const begin = body.indexOf(TASKS_BEGIN)
  const end = body.indexOf(TASKS_END)
  if (begin >= 0 && end > begin) {
    const generated = block.slice(block.indexOf(TASKS_BEGIN), block.indexOf(TASKS_END))
    return { body: body.slice(0, begin) + generated + body.slice(end) }
  }

  const start = /^##\s+Tasks\s*$/im.exec(body)
  if (start && start.index !== undefined) {
    const after = body.slice(start.index + start[0].length)
    const next = /^##\s+/m.exec(after)
    const before = body.slice(0, start.index)
    const rest = next ? after.slice(next.index) : ""
    const joined = `${before.trimEnd()}\n\n${block}${rest ? `\n${rest.trimStart()}` : ""}`
    return { body: joined.replace(/\n{3,}/g, "\n\n") }
  }

  const trimmed = body.trimEnd()
  return { body: `${trimmed}${trimmed ? "\n\n" : ""}${block}` }
}

export function entryFromTask(task: TaskFile, open = true): SessionTaskEntry {
  return {
    id: task.task,
    title: (task.title ?? task.task).trim() || task.task,
    open,
    doneWhen: task.doneWhen,
    ac: task.ac,
    seams: task.seams,
    status: task.status,
    blockedBy: task.blockedBy,
  }
}

const TICKETS_HEADING = /^##\s+Tickets\s*$/im

export function renderTicketList(list: TicketList) {
  const lines = ["## Tickets", `Approved: ${list.approved ? "yes" : "no"}`]
  for (const ticket of list.tickets) {
    lines.push("", `### ${ticket.id}`)
    lines.push(`Title: ${ticket.title}`)
    lines.push(`What to build: ${ticket.whatToBuild}`)
    lines.push(`Blocked by: ${ticket.blockedBy.length ? ticket.blockedBy.join(", ") : "none"}`)
    lines.push(`Acceptance criteria: ${ticket.ac}`)
    lines.push(`Done when: ${ticket.doneWhen}`)
    lines.push(`Status: ${ticket.task ? `open: ${ticket.task}` : "draft"}`)
  }
  return `${lines.join("\n")}\n`
}

/** Replace or insert the readable ## Tickets block, before ## Tasks when it is new. */
export function applyTicketList(body: string, list: TicketList) {
  const block = renderTicketList(list)
  const start = TICKETS_HEADING.exec(body)
  if (start && start.index !== undefined) {
    const after = body.slice(start.index + start[0].length)
    const next = /^##\s+/m.exec(after)
    const rest = next ? after.slice(next.index) : ""
    return `${body.slice(0, start.index).trimEnd()}\n\n${block}\n${rest}`.replace(/\n{3,}/g, "\n\n")
  }
  const tasks = /^##\s+Tasks\s*$/im.exec(body)
  if (tasks && tasks.index !== undefined) {
    return `${body.slice(0, tasks.index).trimEnd()}\n\n${block}\n${body.slice(tasks.index)}`
  }
  const trimmed = body.trimEnd()
  return `${trimmed}${trimmed ? "\n\n" : ""}${block}`
}

function docOf(row: SessionRow, text: string | undefined, chats: string[]): SessionDoc {
  const body = text?.trim() ? text : `# ${row.title}\n`
  return {
    session: row.session,
    slug: row.slug,
    sessions: chats,
    title: row.title,
    status: row.status,
    updated: row.updated,
    problem: sectionOf(body, "Problem") || undefined,
    solution: sectionOf(body, "Solution") || undefined,
    grill: row.grill,
    grillReason: row.grillReason,
    decisions: row.decisions,
    tasks: row.checklist,
    tickets: row.tickets,
    specSeam: row.specSeam,
    retro: row.retro,
    body,
  }
}

function renderBody(doc: SessionDoc) {
  const lines = [
    `# ${doc.title}`,
    "",
    "## Problem",
    doc.problem ?? "",
    "",
    "## Solution",
    doc.solution ?? "",
    "",
    "## Decisions",
    ...doc.decisions.map(renderDecisionLine),
    "",
    renderTasksBlock(doc.tasks).trimEnd(),
    "",
  ]
  return lines.join("\n")
}

/** The readable view of a session. There is no front matter: state is in chief.sqlite. */
export function renderSessionDoc(doc: SessionDoc) {
  const body = doc.body.trim() ? applyTasksBlock(doc.body, doc.tasks).body : renderBody(doc)
  return `${body.trimEnd()}\n`
}

// The sessionument is sessions/<key>/spec.md while open, and archive/<key>/spec.md once session_close moved it.
// A session that does not exist yet resolves to its sessions folder, where session_start will write it.
export function sessionDocPath(store: Store, sessionID: string) {
  return store.file("sessions", sessionID, "spec.md")
}

export async function docFolderOf(store: Store, sessionID: string) {
  if (await exists(store.file("sessions", sessionID, "spec.md"))) return `sessions/${sessionID}`
  if (await exists(store.file("archive", sessionID, "spec.md"))) return `archive/${sessionID}`
  return `sessions/${sessionID}`
}

export async function sessionDocFile(store: Store, sessionID: string) {
  return specFile(store, await docFolderOf(store, sessionID))
}

async function viewOf(store: Store, row: SessionRow) {
  const db = store.peekDb()
  return docOf(row, await readOptional(await sessionDocFile(store, row.session)), db ? dbChatsOf(db, row.session) : [])
}

export async function loadSessionDoc(store: Store, sessionID: string) {
  if (!isSessionId(sessionID)) return undefined
  const db = store.peekDb()
  const row = db && dbGetSession(db, sessionID)
  return row ? viewOf(store, row) : undefined
}

export async function listSessionDocs(store: Store): Promise<SessionDoc[]> {
  const db = store.peekDb()
  return Promise.all((db ? dbListSessions(db) : []).map((row) => viewOf(store, row)))
}

// Resolve a file key or slug to the session. A chat id resolves only through its current-session pointer.
export async function findSessionDoc(store: Store, ref: string) {
  const trimmed = ref.trim()
  if (!isSessionId(trimmed)) return undefined
  const db = store.peekDb()
  if (!db) return undefined
  // A chat's pointer wins, so a chat whose id is also a session key can still switch away from it.
  const pointed = dbGetPointer(db, trimmed)
  const row = (pointed ? dbGetSession(db, pointed) : undefined)
    ?? dbGetSession(db, trimmed)
    ?? dbListSessions(db).find((item) => sessionMatches(item, trimmed))
  return row ? viewOf(store, row) : undefined
}

export type DocRest<F> = F extends (store: Store, sessionID: string, ...rest: infer R) => unknown ? R : never

// Serialise read-modify-write of one session (and its archive move). The lock is keyed on the session's
// file key, not the ref passed in, and is separate from the checklist sync lock, so never nest it.
export async function withDocLock<T>(store: Store, ref: string, write: () => Promise<T>) {
  const doc = await findSessionDoc(store, ref)
  if (!doc) return write()
  return store.withLock(`doc-edit:${doc.session}`, "doc edit", write)
}

// Doc file keys (and slugs) visible to an OpenCode chief session — for board filters.
export async function docKeysForSession(store: Store, sessionID: string) {
  const keys = new Set<string>([sessionID])
  for (const doc of await listSessionDocs(store)) {
    if (!sessionMatches(doc, sessionID) && !doc.sessions.includes(sessionID)) continue
    keys.add(doc.session)
    if (doc.slug) keys.add(doc.slug)
  }
  return keys
}

function applyDocSections(body: string, doc: SessionDoc) {
  let next = body
  if (doc.problem !== undefined) next = applySection(next, "Problem", doc.problem)
  if (doc.solution !== undefined) next = applySection(next, "Solution", doc.solution)
  // Keep the # title heading in sync with front matter title.
  if (doc.title && /^#\s+/m.test(next)) {
    next = next.replace(/^#\s+.+$/m, `# ${doc.title}`)
  }
  return next
}

/**
 * Write the session row, then the readable view. A checklist-only save touches just the checklist column
 * so it cannot overwrite a concurrent decision, and other saves leave the stored checklist alone unless
 * `checklist` is set.
 */
export async function saveSessionDoc(
  store: Store,
  doc: SessionDoc,
  options: { checklistOnly?: boolean; checklist?: boolean } = {},
) {
  const db = store.openDb()
  const current = dbGetSession(db, doc.session)
  const checklist = options.checklistOnly || options.checklist || !current ? doc.tasks : current.checklist
  const base: SessionRow = options.checklistOnly && current ? current : {
    session: doc.session, slug: doc.slug, chats: [], title: doc.title, status: doc.status, grill: doc.grill,
    grillReason: doc.grillReason, decisions: doc.decisions, checklist, tickets: doc.tickets, specSeam: doc.specSeam,
    retro: doc.retro, updated: "",
  }
  const row = { ...base, checklist, updated: new Date().toISOString() }
  dbSaveSession(db, row)
  await mkdir(store.file(...(await docFolderOf(store, doc.session)).split("/")), { recursive: true })
  const path = await sessionDocFile(store, doc.session)
  const existing = await readOptional(path)
  let body = existing?.trim() ? existing : doc.body
  if (!body.trim()) body = renderBody({ ...doc, ...row, sessions: dbChatsOf(db, doc.session), tasks: [] })
  else if (!options.checklistOnly) body = applyDocSections(body, { ...doc, title: row.title })
  if (!options.checklistOnly && row.tickets) body = applyTicketList(body, row.tickets)
  const applied = applyTasksBlock(body, row.checklist)
  await writeAtomic(path, `${applied.body.trimEnd()}\n`)
  return docOf(row, applied.body, dbChatsOf(db, doc.session))
}


export function taskBoundToDoc(task: TaskFile, doc: SessionDoc) {
  if (!task.sessionKey) return false
  return (
    task.sessionKey === doc.session ||
    task.sessionKey === doc.slug ||
    doc.sessions.includes(task.sessionKey)
  )
}

export type ResolvedDoc = {
  path: string
  // Problem/Solution/Done when text for gates, verify and hand-off.
  text: string
  entry: SessionTaskEntry
  sessionDoc: SessionDoc
}

// Build a child-facing slice: session Problem/Solution plus this task's Done when and AC (not sibling tasks).
export function taskSliceText(doc: SessionDoc, entry: SessionTaskEntry) {
  const lines = [
    `# ${entry.id} ${entry.title}`,
    `Problem: ${oneLine(doc.problem ?? "")}`,
    `Solution: ${oneLine(doc.solution ?? "")}`,
    ...(entry.doneWhen ? [`Done when: ${stripDoneWhenPrefix(entry.doneWhen)}`] : []),
    ...(entry.ac ? [`AC: ${entry.ac}`] : []),
    ...(formatSeams(entry.seams) ? [`Seams: ${formatSeams(entry.seams)}`] : []),
    "",
  ]
  return lines.join("\n")
}

// Reads the session + task record bound by session_key.
// Task Done when / AC win over a stale checklist line (tasks are authoritative).
export async function resolveTaskDoc(
  store: Store,
  taskId: string,
  sessionKey: string | undefined,
): Promise<ResolvedDoc | undefined> {
  if (sessionKey) {
    const sessionDoc = await findSessionDoc(store, sessionKey)
    if (sessionDoc) {
      const task = await loadTask(store, taskId)
      let entry = sessionDoc.tasks.find((item) => item.id === taskId)
      if (!entry && task && taskBoundToDoc(task, sessionDoc)) {
        entry = entryFromTask(task)
      } else if (entry && task) {
        entry = {
          ...entry,
          title: task.title || entry.title,
          doneWhen: task.doneWhen || entry.doneWhen,
          ac: task.ac || entry.ac,
          seams: task.seams ?? entry.seams,
          status: task.status || entry.status,
        }
      }
      if (entry) {
        return {
          path: await sessionDocFile(store, sessionDoc.session),
          text: taskSliceText(sessionDoc, entry),
          entry,
          sessionDoc,
        }
      }
    }
  }
  return undefined
}
