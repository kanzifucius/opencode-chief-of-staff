import { parseDocId, parseSessionId, type DocId, type SessionId } from "./identifiers.ts"
import { readOptional } from "./optional.ts"
import { mkdir } from "node:fs/promises"
import { writeAtomic } from "./atomic.ts"
import { exists, type Store } from "./paths.ts"
import { isSafeDocRef } from "./layout.ts"
import {
  docFile,
  listDocFolders,
} from "./layout.ts"
import { formatSeams, loadTask, type Seams, type TaskFile } from "./tasks.ts"
import { stripDoneWhenPrefix } from "../policy/doc.ts"
import { readTemplate } from "../templates.ts"

// One durable session, stored under sessions/<key>/doc.md.
// The file key (`session`) is either a human slug (preferred for multi-chat work) or the first
// OpenCode session id. Several OpenCode chief chats may attach via `sessions:`; task files still
// point at the file key through session_key. Tasks are the checklist source of truth: the
// ## Tasks block between chief:tasks markers is regenerated from task records.

export type SessionDocStatus = "open" | "closed"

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

export type GrillMark = "confirmed" | "skipped"

export type DocDecision = {
  n: number
  question: string
  answer: string
  date: string
}

export type SessionDoc = {
  // Canonical file key under sessions/<session>.md (slug when set on create, else first OpenCode id).
  session: string
  // Optional durable human id. When set on create, the file is named after the slug.
  slug?: string
  // OpenCode chief session ids attached to this doc (may span multiple chats).
  sessions: string[]
  title: string
  status: SessionDocStatus
  updated: string
  goal?: string
  pointers?: string
  ruledOut?: string
  scope?: string
  // Session-level Done when (advisory for the chief). Per-task Done when lives on checklist entries.
  doneWhen?: string
  // Grill mark written by session_decide. Absent on docs written before this field existed.
  grill?: GrillMark
  grillReason?: string
  // Spec path written by spec_write. Absent until a spec is written.
  spec?: string
  decisions: DocDecision[]
  tasks: SessionTaskEntry[]
  body: string
}

const STATUSES: readonly SessionDocStatus[] = ["open", "closed"]
const isStatus = (value: string): value is SessionDocStatus =>
  (STATUSES as readonly string[]).includes(value)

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

function parseSessionsField(raw: string | undefined, fallback: string): string[] {
  if (!raw?.trim()) return fallback ? [fallback] : []
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length ? [...new Set(parts)] : fallback ? [fallback] : []
}

export const SESSION_DOC_TEMPLATE = readTemplate("init/session-doc.md")

/** Delimiters for the generated checklist. Hand-written doc content outside this block is preserved. */
export const TASKS_BEGIN = "<!-- chief:tasks:begin -->"
export const TASKS_END = "<!-- chief:tasks:end -->"

export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  const meta: Record<string, string> = {}
  if (!match) return { meta, body: text }
  for (const line of match[1].split(/\r?\n/)) {
    const i = line.indexOf(":")
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return { meta, body: match[2] }
}

// Same-line whitespace only after the colon. `\s*` would eat the newline on an empty
// `Goal: ` line and capture the next heading (mangling docs on parse → save).
function headingValue(body: string, name: string): string | undefined {
  const match = new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(body)
  return match?.[1]?.trim() || undefined
}

const TASK_ITEM = /^[-*+]\s+\[([ xX])\]\s+`([^`]+)`\s*(?:—|-)?\s*(.*)$/
const NESTED = /^\s{2,}(Done when|AC|Seams|status|blocked by):\s*(.*)$/i

function parseTaskEntries(section: string): SessionTaskEntry[] {
  const tasks: SessionTaskEntry[] = []
  let current: SessionTaskEntry | undefined
  for (const raw of section.split("\n")) {
    const line = raw.replace(/\s+$/, "")
    if (line.includes("chief:tasks:begin") || line.includes("chief:tasks:end")) continue
    const item = TASK_ITEM.exec(line.trim())
    if (item) {
      current = {
        id: item[2].trim(),
        title: (item[3] || "").trim() || item[2].trim(),
        open: item[1] === " ",
      }
      tasks.push(current)
      continue
    }
    if (!current) continue
    const nested = NESTED.exec(line)
    if (!nested) continue
    const key = nested[1].toLowerCase()
    const value = nested[2].trim()
    if (key === "done when") current.doneWhen = value
    else if (key === "ac") current.ac = value
    else if (key === "seams") current.seams = value
    else if (key === "status") current.status = value
    else if (key === "blocked by") {
      const ids = value.split(",").map((part) => part.trim()).filter(Boolean)
      current.blockedBy = ids.length ? ids : undefined
    }
  }
  return tasks
}

/** Slice of the body that holds checklist items (generated markers when present, else ## Tasks). */
export function tasksSectionOf(body: string): string {
  const begin = body.indexOf(TASKS_BEGIN)
  const end = body.indexOf(TASKS_END)
  if (begin >= 0 && end > begin) {
    return body.slice(begin + TASKS_BEGIN.length, end)
  }
  const start = /^##\s+Tasks\s*$/im.exec(body)
  if (!start || start.index === undefined) return ""
  const after = body.slice(start.index + start[0].length)
  const next = /^##\s+/m.exec(after)
  return (next ? after.slice(0, next.index) : after).trimEnd()
}

// Checklist under ## Tasks (generated block when markers exist; legacy section otherwise).
export function tasksOf(body: string): SessionTaskEntry[] {
  return parseTaskEntries(tasksSectionOf(body))
}

const DECISION_LINE = /^D(\d+):\s*(.+)\.\s+(.+)\.\s+(\d{4}-\d{2}-\d{2})\.\s*$/

/** Slice of the body under ## Decisions, stopping at the next heading. */
export function decisionsSectionOf(body: string): string {
  const start = /^##\s+Decisions\s*$/im.exec(body)
  if (!start || start.index === undefined) return ""
  const after = body.slice(start.index + start[0].length)
  const next = /^##\s+/m.exec(after)
  return (next ? after.slice(0, next.index) : after).trimEnd()
}

export function decisionsOf(body: string): DocDecision[] {
  const decisions: DocDecision[] = []
  for (const raw of decisionsSectionOf(body).split("\n")) {
    const match = DECISION_LINE.exec(raw.trim())
    if (!match) continue
    decisions.push({
      n: Number(match[1]),
      question: match[2].trim(),
      answer: match[3].trim(),
      date: match[4],
    })
  }
  return decisions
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

export function parseSessionDoc(session: string, text: string): SessionDoc {
  const { meta, body } = parseFrontMatter(text)
  const key = meta.session && isSafeDocRef(meta.session) ? meta.session : session
  const title =
    meta.title ||
    /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ||
    key
  const status: SessionDocStatus =
    meta.status && isStatus(meta.status) ? meta.status : "open"
  const slug = meta.slug?.trim() || undefined
  const grill = meta.grill && isGrillMark(meta.grill) ? meta.grill : undefined
  const grillReason = meta.grill_reason?.trim() || undefined
  const parsedBody = body.trim() ? body : `# ${title}\n`
  return {
    session: key,
    slug,
    sessions: parseSessionsField(meta.sessions, key),
    title,
    status,
    updated: meta.updated || new Date().toISOString(),
    goal: headingValue(body, "Goal"),
    pointers: headingValue(body, "Pointers"),
    ruledOut: headingValue(body, "Ruled out"),
    scope: headingValue(body, "Scope"),
    doneWhen: headingValue(body, "Done when"),
    grill,
    grillReason,
    spec: headingValue(body, "Spec"),
    decisions: decisionsOf(parsedBody),
    tasks: tasksOf(body),
    body: parsedBody,
  }
}

function renderBody(doc: SessionDoc) {
  const lines = [
    `# ${doc.title}`,
    headingLine("Goal", doc.goal ?? ""),
    headingLine("Pointers", doc.pointers ?? ""),
    headingLine("Ruled out", doc.ruledOut ?? ""),
    headingLine("Scope", doc.scope ?? ""),
    ...(doc.doneWhen !== undefined && doc.doneWhen !== ""
      ? [headingLine("Done when", doc.doneWhen)]
      : []),
    ...(doc.spec ? [headingLine("Spec", doc.spec)] : []),
    "",
    "## Decisions",
    ...doc.decisions.map(renderDecisionLine),
    "",
    renderTasksBlock(doc.tasks).trimEnd(),
    "",
  ]
  return lines.join("\n")
}

function renderFrontMatter(doc: SessionDoc) {
  const sessions =
    doc.sessions.length > 0 ? doc.sessions : [doc.session]
  return [
    "---",
    `session: ${doc.session}`,
    ...(doc.slug ? [`slug: ${doc.slug}`] : []),
    `sessions: ${sessions.join(", ")}`,
    `title: ${doc.title}`,
    `status: ${doc.status}`,
    ...(doc.grill ? [`grill: ${doc.grill}`] : []),
    ...(doc.grillReason ? [`grill_reason: ${doc.grillReason}`] : []),
    `updated: ${doc.updated}`,
    "---",
    "",
  ].join("\n")
}

export function renderSessionDoc(doc: SessionDoc) {
  const body = doc.body.trim()
    ? applyTasksBlock(doc.body, doc.tasks).body
    : renderBody(doc)
  return `${renderFrontMatter(doc)}${body.trimEnd()}\n`
}

// The doc lives at sessions/<key>/doc.md while open, and at archive/<key>/doc.md once session_close moved it.
// A doc that does not exist yet resolves to its sessions folder, where session_start will write it.
export function sessionDocPath(store: Store, sessionID: string) {
  return store.file("sessions", sessionID, "doc.md")
}

export async function docFolderOf(store: Store, sessionID: string) {
  if (await exists(store.file("sessions", sessionID, "doc.md"))) return `sessions/${sessionID}`
  if (await exists(store.file("archive", sessionID, "doc.md"))) return `archive/${sessionID}`
  return `sessions/${sessionID}`
}

export async function sessionDocFile(store: Store, sessionID: string) {
  return docFile(store, await docFolderOf(store, sessionID))
}

export async function loadSessionDoc(store: Store, sessionID: string) {
  if (!isSessionId(sessionID)) return undefined
  const text = await readOptional(await sessionDocFile(store, sessionID))
  return text === undefined ? undefined : parseSessionDoc(sessionID, text)
}

export async function listSessionDocs(store: Store): Promise<SessionDoc[]> {
  const docs: SessionDoc[] = []
  for (const folder of await listDocFolders(store)) {
    const key = folder.split("/")[1] ?? ""
    const text = await readOptional(docFile(store, folder))
    if (text !== undefined && isSessionId(key)) docs.push(parseSessionDoc(key, text))
  }
  return docs
}

function docMatchesRef(doc: SessionDoc, ref: string) {
  return (
    doc.session === ref ||
    doc.slug === ref ||
    doc.sessions.includes(ref)
  )
}

// Resolve a file key, slug, or attached OpenCode session id to the doc.
export async function findSessionDoc(store: Store, ref: string) {
  const trimmed = ref.trim()
  if (!isSessionId(trimmed)) return undefined
  const byPath = await loadSessionDoc(store, trimmed)
  if (byPath) return byPath
  for (const doc of await listSessionDocs(store)) {
    if (docMatchesRef(doc, trimmed)) return doc
  }
  return undefined
}

export type DocRest<F> = F extends (store: Store, sessionID: string, ...rest: infer R) => unknown ? R : never

// Serialise read-modify-write of one doc (and its archive move). The lock is keyed on the doc's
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
    if (!docMatchesRef(doc, sessionID)) continue
    keys.add(doc.session)
    if (doc.slug) keys.add(doc.slug)
  }
  return keys
}

export function headingLine(name: string, value: string) {
  return value ? `${name}: ${value}` : `${name}:`
}

/** Update or insert a `Name: value` line without rewriting the rest of the body. */
export function applyHeadingLine(body: string, name: string, value: string | undefined) {
  if (value === undefined) return body
  const line = headingLine(name, value)
  // Same-line whitespace only — see headingValue.
  const re = new RegExp(`^${name}:[ \\t]*.*$`, "im")
  if (re.test(body)) return body.replace(re, line)
  const title = /^#\s+.+$/m.exec(body)
  if (title && title.index !== undefined) {
    const at = title.index + title[0].length
    const rest = body.slice(at).replace(/^\r?\n/, "")
    return `${body.slice(0, at)}\n${line}\n${rest}`
  }
  return `${line}\n${body}`
}

function applyDocHeadings(body: string, doc: SessionDoc) {
  let next = body
  next = applyHeadingLine(next, "Goal", doc.goal ?? "")
  next = applyHeadingLine(next, "Pointers", doc.pointers ?? "")
  next = applyHeadingLine(next, "Ruled out", doc.ruledOut ?? "")
  next = applyHeadingLine(next, "Scope", doc.scope ?? "")
  if (doc.doneWhen !== undefined && doc.doneWhen !== "") {
    next = applyHeadingLine(next, "Done when", doc.doneWhen)
  }
  if (doc.spec) next = applyHeadingLine(next, "Spec", doc.spec)
  // Keep the # title heading in sync with front matter title.
  if (doc.title && /^#\s+/m.test(next)) {
    next = next.replace(/^#\s+.+$/m, `# ${doc.title}`)
  }
  return next
}

export async function saveSessionDoc(
  store: Store,
  doc: SessionDoc,
  options: { checklistOnly?: boolean } = {},
) {
  await mkdir(store.file("sessions"), { recursive: true })
  const sessions =
    doc.sessions.length > 0 ? [...new Set(doc.sessions)] : [doc.session]
  const next = { ...doc, sessions, updated: new Date().toISOString() }
  const path = await sessionDocFile(store, doc.session)
  await mkdir(store.file(...(await docFolderOf(store, doc.session)).split("/")), { recursive: true })
  const existing = await readOptional(path)
  let bodySource = next.body
  if (existing) {
    const { body: rawBody } = parseFrontMatter(existing)
    bodySource = rawBody.trim() ? rawBody : next.body
  }
  if (!bodySource.trim()) {
    bodySource = renderBody({ ...next, tasks: [] })
  } else if (!options.checklistOnly) {
    bodySource = applyDocHeadings(bodySource, next)
  }
  const applied = applyTasksBlock(bodySource, next.tasks)
  const toWrite = {
    ...next,
    body: applied.body,
    tasks: tasksOf(applied.body),
  }
  const body = options.checklistOnly ? applied.body : `${applied.body.trimEnd()}\n`
  await writeAtomic(path, `${renderFrontMatter(toWrite)}${body}`)
  return toWrite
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
  // Goal/Scope/Done when text for gates, verify and hand-off.
  text: string
  entry: SessionTaskEntry
  sessionDoc: SessionDoc
}

// Build a child-facing slice: session Goal/Scope plus this task's Done when and AC (not sibling tasks).
export function taskSliceText(doc: SessionDoc, entry: SessionTaskEntry) {
  const lines = [
    `# ${entry.id} ${entry.title}`,
    `Goal: ${doc.goal ?? ""}`,
    ...(doc.pointers ? [`Pointers: ${doc.pointers}`] : []),
    ...(doc.ruledOut ? [`Ruled out: ${doc.ruledOut}`] : []),
    `Scope: ${doc.scope ?? ""}`,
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
