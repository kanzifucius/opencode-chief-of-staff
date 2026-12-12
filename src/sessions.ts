import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { briefHeadings } from "./context.ts"
import type { FormDef, FormStringField } from "./forms.ts"
import type { Store } from "./state.ts"
import { formatSeams, listTasks, loadTask, onTaskWrite, upsertTask, type Seams, type TaskFile } from "./tasks.ts"

// One durable session brief, stored under sessions/<key>.md.
// The file key (`session`) is either a human slug (preferred for multi-chat work) or the first
// OpenCode session id. Several OpenCode chief chats may attach via `sessions:`; task files still
// point at the file key through brief_session. Tasks are the checklist source of truth: the
// ## Tasks block between chief:tasks markers is regenerated from task records.

export type SessionBriefStatus = "open" | "closed"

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

export type BriefDecision = {
  n: number
  question: string
  answer: string
  date: string
}

export type SessionBrief = {
  // Canonical file key under sessions/<session>.md (slug when set on create, else first OpenCode id).
  session: string
  // Optional durable human id. When set on create, the file is named after the slug.
  slug?: string
  // OpenCode chief session ids attached to this brief (may span multiple chats).
  sessions: string[]
  title: string
  status: SessionBriefStatus
  updated: string
  goal?: string
  pointers?: string
  ruledOut?: string
  scope?: string
  // Session-level Done when (advisory for the chief). Per-task Done when lives on checklist entries.
  doneWhen?: string
  // Grill mark written by brief_grill. Absent on briefs written before this field existed.
  grill?: GrillMark
  grillReason?: string
  // Spec path written by spec_write. Absent until a spec is written.
  spec?: string
  decisions: BriefDecision[]
  tasks: SessionTaskEntry[]
  body: string
}

const STATUSES: readonly SessionBriefStatus[] = ["open", "closed"]
const isStatus = (value: string): value is SessionBriefStatus =>
  (STATUSES as readonly string[]).includes(value)

const GRILL_MARKS: readonly GrillMark[] = ["confirmed", "skipped"]
const isGrillMark = (value: string): value is GrillMark =>
  (GRILL_MARKS as readonly string[]).includes(value)

// OpenCode session ids and human slugs share path-safety rules (typically ses_… or ope-sprint-14).
export function isSessionId(id: string) {
  const trimmed = id.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length < 200 &&
    !trimmed.startsWith("_") &&
    !/[\/\\\0]/.test(trimmed) &&
    !trimmed.includes("..")
  )
}

// Human slug for a durable brief: lowercase letters, digits, and hyphens (e.g. ope-sprint-14).
export function isBriefSlug(id: string) {
  return /^[a-z][a-z0-9-]{0,80}$/.test(id.trim())
}

function parseSessionsField(raw: string | undefined, fallback: string): string[] {
  if (!raw?.trim()) return fallback ? [fallback] : []
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length ? [...new Set(parts)] : fallback ? [fallback] : []
}

export const SESSION_BRIEF_TEMPLATE = `---
session: <brief-key-or-slug>
slug: <optional-durable-slug>
sessions: <opencode-session-id>[, <another-session-id>]
title: <short session outcome>
status: open
updated: <iso>
---

# <title>
Goal: the shared outcome and why it matters.
Pointers: files, issues and wiki pages to read. Paths, not pasted content.
Ruled out: what was tried or decided against.
Scope: what may change across this session; what must not.
Done when: optional session-level checks for when the *chat* is finished (not a substitute for per-task verify).

## Decisions
D1: <question>. <answer>. <yyyy-mm-dd>.

## Tasks
<!-- chief:tasks:begin -->
- [ ] \`task-id\` — Short task title
  Done when: \`npm test -- something\`
  AC: WHEN … the system SHALL …
  Seams: optional test boundary, under AC
<!-- chief:tasks:end -->

Prefer checklist tasks over \`## Phases\` on legacy per-task briefs. The checklist between the markers is generated from task records (Done when / AC live on \`tasks/<id>.md\`); edit Goal / Scope, \`## Decisions\`, and other hand-written sections outside the markers only. Record each settled decision with \`brief_decide\`. Call \`brief_grill\` to mark the grill \`confirmed\` or \`skipped\`.
Call \`brief_ensure\` (optional \`slug\`) once, then \`task_open\` to append tasks. When \`features.grill\` is on, \`task_open\` waits until \`brief_grill\` marks this brief \`confirmed\` or \`skipped\`. When \`features.spec\` is on and the session will have more than one task, \`spec_write\` records the spec and this brief gains \`Spec: <path>\` before the second \`task_open\`. \`ticket_draft\` stores the proposed split under \`## Tickets\`. \`ticket_approve\` marks that list accepted. A later \`task_open\` must match the approved title and edges. A new chief chat resumes the same brief with \`brief_resume\` (or \`brief_ensure\` with the same slug) so the transcript can reset without losing the checklist.
`

/** Delimiters for the generated checklist. Hand-written brief content outside this block is preserved. */
export const TASKS_BEGIN = "<!-- chief:tasks:begin -->"
export const TASKS_END = "<!-- chief:tasks:end -->"

function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  const meta: Record<string, string> = {}
  if (!match) return { meta, body: text }
  for (const line of match[1].split("\n")) {
    const i = line.indexOf(":")
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return { meta, body: match[2] }
}

// Same-line whitespace only after the colon. `\s*` would eat the newline on an empty
// `Goal: ` line and capture the next heading (mangling briefs on parse → save).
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

export function decisionsOf(body: string): BriefDecision[] {
  const decisions: BriefDecision[] = []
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

export function renderDecisionLine(decision: BriefDecision) {
  return `D${decision.n}: ${decision.question}. ${decision.answer}. ${decision.date}.`
}

function oneLine(value: string) {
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
  if (entry.doneWhen) lines.push(`  Done when: ${entry.doneWhen}`)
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
 * Returns migrated=true when a legacy unmarked ## Tasks section (or missing section) was rewritten.
 */
export function applyTasksBlock(
  body: string,
  entries: SessionTaskEntry[],
): { body: string; migrated: boolean } {
  const block = renderTasksBlock(entries).trimEnd() + "\n"
  const begin = body.indexOf(TASKS_BEGIN)
  const end = body.indexOf(TASKS_END)
  if (begin >= 0 && end > begin) {
    // Expand to include a preceding ## Tasks heading when present.
    let start = begin
    const before = body.slice(0, begin)
    const heading = /(^|\n)##\s+Tasks\s*\n$/i.exec(before)
    if (heading) start = begin - heading[0].length + (heading[1] === "\n" ? 1 : 0)
    const afterEnd = end + TASKS_END.length
    const rest = body.slice(afterEnd).replace(/^\n*/, "\n")
    return { body: `${body.slice(0, start)}${block}${rest}`.replace(/\n{3,}/g, "\n\n"), migrated: false }
  }

  const start = /^##\s+Tasks\s*$/im.exec(body)
  if (start && start.index !== undefined) {
    const after = body.slice(start.index + start[0].length)
    const next = /^##\s+/m.exec(after)
    const before = body.slice(0, start.index)
    const rest = next ? after.slice(next.index) : ""
    const joined = `${before.trimEnd()}\n\n${block}${rest ? `\n${rest.trimStart()}` : ""}`
    return { body: joined.replace(/\n{3,}/g, "\n\n"), migrated: true }
  }

  const trimmed = body.trimEnd()
  return {
    body: `${trimmed}${trimmed ? "\n\n" : ""}${block}`,
    migrated: true,
  }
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

export function parseSessionBrief(session: string, text: string): SessionBrief {
  const { meta, body } = parseFrontMatter(text)
  const key = meta.session || session
  const title =
    meta.title ||
    /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ||
    key
  const status: SessionBriefStatus =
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

function renderBody(brief: SessionBrief) {
  const lines = [
    `# ${brief.title}`,
    headingLine("Goal", brief.goal ?? ""),
    headingLine("Pointers", brief.pointers ?? ""),
    headingLine("Ruled out", brief.ruledOut ?? ""),
    headingLine("Scope", brief.scope ?? ""),
    ...(brief.doneWhen !== undefined && brief.doneWhen !== ""
      ? [headingLine("Done when", brief.doneWhen)]
      : []),
    ...(brief.spec ? [headingLine("Spec", brief.spec)] : []),
    "",
    "## Decisions",
    ...brief.decisions.map(renderDecisionLine),
    "",
    renderTasksBlock(brief.tasks).trimEnd(),
    "",
  ]
  return lines.join("\n")
}

function renderFrontMatter(brief: SessionBrief) {
  const sessions =
    brief.sessions.length > 0 ? brief.sessions : [brief.session]
  return [
    "---",
    `session: ${brief.session}`,
    ...(brief.slug ? [`slug: ${brief.slug}`] : []),
    `sessions: ${sessions.join(", ")}`,
    `title: ${brief.title}`,
    `status: ${brief.status}`,
    ...(brief.grill ? [`grill: ${brief.grill}`] : []),
    ...(brief.grillReason ? [`grill_reason: ${brief.grillReason}`] : []),
    `updated: ${brief.updated}`,
    "---",
    "",
  ].join("\n")
}

export function renderSessionBrief(brief: SessionBrief) {
  const body = brief.body.trim()
    ? applyTasksBlock(brief.body, brief.tasks).body
    : renderBody(brief)
  return `${renderFrontMatter(brief)}${body.trimEnd()}\n`
}

export function sessionBriefPath(store: Store, sessionID: string) {
  return store.file("sessions", `${sessionID}.md`)
}

export async function loadSessionBrief(store: Store, sessionID: string) {
  if (!isSessionId(sessionID)) return undefined
  const text = await readFile(sessionBriefPath(store, sessionID), "utf8").catch(() => undefined)
  return text === undefined ? undefined : parseSessionBrief(sessionID, text)
}

export async function listSessionBriefs(store: Store): Promise<SessionBrief[]> {
  const names = await readdir(store.file("sessions")).catch(() => [] as string[])
  const briefs: SessionBrief[] = []
  for (const name of names) {
    if (!name.endsWith(".md") || name.startsWith("_") || name.endsWith(".spec.md")) continue
    const key = name.slice(0, -3)
    const brief = await loadSessionBrief(store, key)
    if (brief) briefs.push(brief)
  }
  return briefs
}

function briefMatchesRef(brief: SessionBrief, ref: string) {
  return (
    brief.session === ref ||
    brief.slug === ref ||
    brief.sessions.includes(ref)
  )
}

// Resolve a file key, slug, or attached OpenCode session id to the brief.
export async function findSessionBrief(store: Store, ref: string) {
  const trimmed = ref.trim()
  if (!isSessionId(trimmed)) return undefined
  const byPath = await loadSessionBrief(store, trimmed)
  if (byPath) return byPath
  for (const brief of await listSessionBriefs(store)) {
    if (briefMatchesRef(brief, trimmed)) return brief
  }
  return undefined
}

// Brief file keys (and slugs) visible to an OpenCode chief session — for board filters.
export async function briefKeysForSession(store: Store, sessionID: string) {
  const keys = new Set<string>([sessionID])
  for (const brief of await listSessionBriefs(store)) {
    if (!briefMatchesRef(brief, sessionID)) continue
    keys.add(brief.session)
    if (brief.slug) keys.add(brief.slug)
  }
  return keys
}

export type SaveBriefOptions = {
  /** When true, write `<file>.bak` before rewriting a legacy unmarked checklist (idempotent sync skips when already marked). */
  backupIfMigrating?: boolean
}

function headingLine(name: string, value: string) {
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

function applyBriefHeadings(body: string, brief: SessionBrief) {
  let next = body
  next = applyHeadingLine(next, "Goal", brief.goal ?? "")
  next = applyHeadingLine(next, "Pointers", brief.pointers ?? "")
  next = applyHeadingLine(next, "Ruled out", brief.ruledOut ?? "")
  next = applyHeadingLine(next, "Scope", brief.scope ?? "")
  if (brief.doneWhen !== undefined && brief.doneWhen !== "") {
    next = applyHeadingLine(next, "Done when", brief.doneWhen)
  }
  if (brief.spec) next = applyHeadingLine(next, "Spec", brief.spec)
  // Keep the # title heading in sync with front matter title.
  if (brief.title && /^#\s+/m.test(next)) {
    next = next.replace(/^#\s+.+$/m, `# ${brief.title}`)
  }
  return next
}

export async function saveSessionBrief(
  store: Store,
  brief: SessionBrief,
  options: SaveBriefOptions = {},
) {
  await mkdir(store.file("sessions"), { recursive: true })
  const sessions =
    brief.sessions.length > 0 ? [...new Set(brief.sessions)] : [brief.session]
  const next = { ...brief, sessions, updated: new Date().toISOString() }
  const path = sessionBriefPath(store, brief.session)
  const existing = await readFile(path, "utf8").catch(() => undefined)
  let bodySource = next.body
  if (existing) {
    const { body: rawBody } = parseFrontMatter(existing)
    bodySource = rawBody.trim() ? rawBody : next.body
  }
  if (!bodySource.trim()) {
    bodySource = renderBody({ ...next, tasks: [] })
  } else {
    bodySource = applyBriefHeadings(bodySource, next)
  }
  const applied = applyTasksBlock(bodySource, next.tasks)
  if (
    options.backupIfMigrating &&
    applied.migrated &&
    existing &&
    !existing.includes(TASKS_BEGIN)
  ) {
    await copyFile(path, `${path}.bak`)
  }
  const toWrite = {
    ...next,
    body: applied.body,
    tasks: tasksOf(applied.body),
  }
  await writeFile(path, `${renderFrontMatter(toWrite)}${applied.body.trimEnd()}\n`)
  return toWrite
}

function taskBoundToBrief(task: TaskFile, brief: SessionBrief) {
  if (!task.briefSession) return false
  return (
    task.briefSession === brief.session ||
    task.briefSession === brief.slug ||
    brief.sessions.includes(task.briefSession)
  )
}

/**
 * Regenerate the session brief checklist from task records (SSOT).
 * Live bound tasks appear open; previously checked-off entries whose task files are gone stay closed.
 * Copies Done when / AC from a legacy checklist entry onto the task file when the task lacks them.
 */
export async function syncSessionChecklist(
  store: Store,
  sessionRef: string,
  options: SaveBriefOptions & { closing?: SessionTaskEntry } = {},
): Promise<SessionBrief | undefined> {
  const brief = await findSessionBrief(store, sessionRef)
  if (!brief) return undefined

  const allTasks = await listTasks(store)
  const live = allTasks.filter((task) => taskBoundToBrief(task, brief))

  // Lift Done when / AC from checklist onto task files when missing (legacy dual-write cleanup).
  for (const task of live) {
    const prior = brief.tasks.find((entry) => entry.id === task.task)
    if (!prior) continue
    const doneWhen = task.doneWhen || prior.doneWhen
    const ac = task.ac || prior.ac
    if ((doneWhen && doneWhen !== task.doneWhen) || (ac && ac !== task.ac)) {
      await upsertTask(
        store,
        task.task,
        { ...(doneWhen ? { doneWhen } : {}), ...(ac ? { ac } : {}) },
        { skipChecklistSync: true },
      )
    }
  }

  const closing = options.closing
  const closingId = closing?.id
  const refreshed = await listTasks(store)
  // While closing, the task file may still exist — treat it as closed for this sync.
  const liveNow = refreshed.filter(
    (task) => taskBoundToBrief(task, brief) && task.task !== closingId,
  )
  const liveIdsNow = new Set(liveNow.map((task) => task.task))

  const closedKept = brief.tasks.filter((entry) => !entry.open && !liveIdsNow.has(entry.id))
  const closed = [...closedKept]
  if (closing) {
    const next = { ...closing, open: false as const, status: closing.status ?? "done" }
    const index = closed.findIndex((entry) => entry.id === closing.id)
    if (index >= 0) closed[index] = next
    else closed.push(next)
  }

  // Stable order: existing brief order for surviving ids, then new live tasks, then closed ledger.
  const order: string[] = []
  for (const entry of brief.tasks) {
    if (liveIdsNow.has(entry.id) || closed.some((c) => c.id === entry.id)) {
      if (!order.includes(entry.id)) order.push(entry.id)
    }
  }
  for (const task of liveNow) {
    if (!order.includes(task.task)) order.push(task.task)
  }
  for (const entry of closed) {
    if (!order.includes(entry.id)) order.push(entry.id)
  }

  const byLive = new Map(liveNow.map((task) => [task.task, task]))
  const byClosed = new Map(closed.map((entry) => [entry.id, entry]))
  const tasks: SessionTaskEntry[] = order.map((id) => {
    const task = byLive.get(id)
    if (task) return entryFromTask(task, true)
    return byClosed.get(id) ?? { id, title: id, open: false, status: "done" }
  })

  return saveSessionBrief(store, { ...brief, tasks }, { backupIfMigrating: options.backupIfMigrating !== false })
}

export type EnsureResult = {
  session: string
  slug?: string
  title: string
  path: string
  created: boolean
  attached: boolean
  status: SessionBriefStatus
  sessions: string[]
}

async function attachOpenCodeSession(
  store: Store,
  brief: SessionBrief,
  sessionID: string,
): Promise<{ brief: SessionBrief; attached: boolean }> {
  if (brief.sessions.includes(sessionID) || brief.session === sessionID) {
    return { brief, attached: false }
  }
  if (brief.status === "closed") {
    throw new Error(
      `Session brief ${brief.session} is closed. Create a new brief (or reopen) before attaching ${sessionID}.`,
    )
  }
  const other = await findSessionBrief(store, sessionID)
  if (other && other.session !== brief.session) {
    throw new Error(
      `OpenCode session ${sessionID} is already attached to session brief ${other.session}. One chief chat maps to one brief.`,
    )
  }
  const next = await saveSessionBrief(store, {
    ...brief,
    sessions: [...brief.sessions, sessionID],
  })
  return { brief: next, attached: true }
}

function toEnsureResult(
  brief: SessionBrief,
  path: string,
  created: boolean,
  attached: boolean,
): EnsureResult {
  return {
    session: brief.session,
    slug: brief.slug,
    title: brief.title,
    path,
    created,
    attached,
    status: brief.status,
    sessions: brief.sessions,
  }
}

// Create or load a brief for this chief OpenCode session. Optional slug makes the brief durable
// across chats: a later chief session calls brief_ensure/brief_resume with the same slug to attach.
export async function ensureSessionBrief(
  store: Store,
  sessionID: string,
  input: { title?: string; slug?: string } = {},
): Promise<EnsureResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const slug = (input.slug ?? "").trim()
  if (slug) {
    if (!isBriefSlug(slug)) {
      throw new Error(
        `"${slug}" is not a usable brief slug. Use lowercase letters, digits and hyphens (e.g. ope-sprint-14).`,
      )
    }
  }

  const mine = await findSessionBrief(store, sessionID)
  if (slug) {
    const bySlug = await findSessionBrief(store, slug)
    if (bySlug) {
      if (mine && mine.session !== bySlug.session) {
        throw new Error(
          `OpenCode session ${sessionID} is already on brief ${mine.session}; cannot also attach slug ${slug} (${bySlug.session}).`,
        )
      }
      const { brief, attached } = await attachOpenCodeSession(store, bySlug, sessionID)
      if (!brief.slug) {
        const withSlug = await saveSessionBrief(store, { ...brief, slug })
        await syncSessionChecklist(store, withSlug.session)
        return toEnsureResult(withSlug, sessionBriefPath(store, withSlug.session), false, attached)
      }
      await syncSessionChecklist(store, brief.session)
      return toEnsureResult(brief, sessionBriefPath(store, brief.session), false, attached)
    }
    if (mine) {
      if (mine.slug && mine.slug !== slug) {
        throw new Error(
          `Session brief ${mine.session} already has slug ${mine.slug}; cannot rename to ${slug}.`,
        )
      }
      const stamped = mine.slug
        ? mine
        : await saveSessionBrief(store, { ...mine, slug })
      const { brief, attached } = await attachOpenCodeSession(store, stamped, sessionID)
      await syncSessionChecklist(store, brief.session)
      return toEnsureResult(brief, sessionBriefPath(store, brief.session), false, attached)
    }
    const title = (input.title ?? "").trim() || slug
    const brief: SessionBrief = {
      session: slug,
      slug,
      sessions: [sessionID],
      title,
      status: "open",
      updated: new Date().toISOString(),
      goal: "",
      pointers: "",
      ruledOut: "",
      scope: "",
      decisions: [],
      tasks: [],
      body: "",
    }
    const saved = await saveSessionBrief(store, brief)
    await syncSessionChecklist(store, saved.session)
    return toEnsureResult(saved, sessionBriefPath(store, saved.session), true, true)
  }

  if (mine) {
    const { brief, attached } = await attachOpenCodeSession(store, mine, sessionID)
    await syncSessionChecklist(store, brief.session)
    return toEnsureResult(brief, sessionBriefPath(store, brief.session), false, attached)
  }

  const title = (input.title ?? "").trim() || "Session"
  const brief: SessionBrief = {
    session: sessionID,
    sessions: [sessionID],
    title,
    status: "open",
    updated: new Date().toISOString(),
    goal: "",
    pointers: "",
    ruledOut: "",
    scope: "",
    decisions: [],
    tasks: [],
    body: "",
  }
  const saved = await saveSessionBrief(store, brief)
  await syncSessionChecklist(store, saved.session)
  return toEnsureResult(saved, sessionBriefPath(store, saved.session), true, true)
}

// Attach this OpenCode session to an existing open brief (by slug, or the latest open brief).
export async function resumeSessionBrief(
  store: Store,
  sessionID: string,
  input: { slug?: string } = {},
): Promise<EnsureResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const slug = (input.slug ?? "").trim()
  if (slug) {
    const existing = await findSessionBrief(store, slug)
    if (!existing) {
      throw new Error(
        `No session brief for slug ${slug}. Call brief_ensure with that slug to create one, or omit slug to resume the latest open brief.`,
      )
    }
    return ensureSessionBrief(store, sessionID, { slug, title: existing.title })
  }

  const mine = await findSessionBrief(store, sessionID)
  if (mine) {
    await syncSessionChecklist(store, mine.session)
    return toEnsureResult(mine, sessionBriefPath(store, mine.session), false, false)
  }

  // Newest `updated` first. Tie-break on session key so equal timestamps (same ms) stay deterministic across hosts.
  const open = (await listSessionBriefs(store))
    .filter((brief) => brief.status === "open")
    .sort((a, b) => {
      if (a.updated < b.updated) return 1
      if (a.updated > b.updated) return -1
      return b.session.localeCompare(a.session)
    })
  if (!open.length) {
    throw new Error(
      "No open session brief to resume. Call brief_ensure (optionally with a slug) to create one.",
    )
  }
  const { brief, attached } = await attachOpenCodeSession(store, open[0], sessionID)
  await syncSessionChecklist(store, brief.session)
  return toEnsureResult(brief, sessionBriefPath(store, brief.session), false, attached)
}

export function formatEnsure(result: EnsureResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}.md`
  const slugBit = result.slug ? ` Slug: ${result.slug}.` : ""
  const attachedBit = result.sessions.length
    ? ` Attached OpenCode sessions: ${result.sessions.join(", ")}.`
    : ""
  if (result.created) {
    return `Created session brief ${result.session} at ${rel}.${slugBit}${attachedBit} Title: ${result.title}. Fill Goal / Scope, then call task_open to append checklist tasks. Pass the same slug to brief_ensure / brief_resume from a later chief chat to keep this checklist.`
  }
  if (result.attached) {
    return `Attached this chief session to brief ${result.session} at ${rel} (status: ${result.status}).${slugBit}${attachedBit} Title: ${result.title}. Reuse the checklist; do not create a second brief.`
  }
  return `Session brief ${result.session} already available at ${rel} (status: ${result.status}).${slugBit}${attachedBit} Title: ${result.title}. Reuse it; do not create a second brief for this session.`
}

export function formatResume(result: EnsureResult, stateDir = ".chief") {
  const base = formatEnsure(result, stateDir)
  if (result.created) return base
  return result.attached
    ? `Resumed session brief ${result.session}. ${base}`
    : `Already on session brief ${result.session}. ${base}`
}

export type BriefEnsureContext = {
  sessionID?: string
}

export function briefEnsureTool(store: Store) {
  return {
    name: "brief_ensure",
    description: `Create or load a session brief under ${store.stateDir}/sessions/<key>.md for the current chief OpenCode session. Idempotent for that chat. Regenerates the ## Tasks checklist from bound task records. Optional slug names the file and lets later chief chats attach with the same slug (or brief_resume) so the checklist spans multiple transcripts.`,
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short session outcome title used when creating the brief. Ignored when the brief already exists.",
        },
        slug: {
          type: "string",
          description:
            "Optional durable brief id (lowercase letters, digits, hyphens). When set on create, the file is sessions/<slug>.md. Pass the same slug from a new chief chat to attach instead of starting a fresh brief.",
        },
        session: {
          type: "string",
          description:
            "Optional OpenCode session id. Prefer omitting this so the tool uses the calling session. Pass only when the host context has no session id (tests).",
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { title?: unknown; slug?: unknown; session?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_ensure from the chief session, or pass session explicitly.",
        )
      }
      const result = await ensureSessionBrief(store, sessionID, {
        title: input.title !== undefined ? String(input.title) : undefined,
        slug: input.slug !== undefined ? String(input.slug) : undefined,
      })
      return { content: formatEnsure(result, store.stateDir) }
    },
  }
}

async function openBriefForWrite(store: Store, sessionID: string) {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) {
    throw new Error(
      `No session brief for ${sessionID}. Call brief_ensure first, then brief_decide or brief_grill.`,
    )
  }
  if (brief.status === "closed") {
    throw new Error(`Session brief ${brief.session} is closed. Decisions stay on the archived brief.`)
  }
  return brief
}

export async function replaceBriefBody(store: Store, session: string, body: string) {
  const path = sessionBriefPath(store, session)
  const existing = await readFile(path, "utf8")
  const parsed = parseFrontMatter(existing)
  const header = existing.slice(0, existing.length - parsed.body.length)
  await writeFile(path, `${header}${body.trimEnd()}\n`)
}

export type DecideResult = {
  session: string
  decision: BriefDecision
}

export async function decideSessionBrief(
  store: Store,
  sessionID: string,
  input: { question?: string; answer?: string; date?: string },
): Promise<DecideResult> {
  const brief = await openBriefForWrite(store, sessionID)
  const question = oneLine(input.question ?? "")
  const answer = oneLine(input.answer ?? "")
  if (!question) throw new Error("brief_decide requires a question.")
  if (!answer) throw new Error("brief_decide requires an answer.")
  const date = (input.date ?? "").trim() || new Date().toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("brief_decide date must be yyyy-mm-dd.")
  }
  const n = brief.decisions.reduce((max, decision) => Math.max(max, decision.n), 0) + 1
  const decision = { n, question, answer, date }
  const body = applyDecisionLine(brief.body, renderDecisionLine(decision))
  await replaceBriefBody(store, brief.session, body)
  await saveSessionBrief(store, { ...brief, body, decisions: [...brief.decisions, decision] })
  return { session: brief.session, decision }
}

export function formatDecide(result: DecideResult) {
  return `Recorded ${renderDecisionLine(result.decision)} on session brief ${result.session}.`
}

export function briefDecideTool(store: Store) {
  return {
    name: "brief_decide",
    description:
      "Append one settled decision to the session brief under ## Decisions. Call this after each answered grill round so a later brief_resume can read what was settled. Does not mark the grill confirmed.",
    input: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "The question the user answered.",
        },
        answer: {
          type: "string",
          description: "The answer the user confirmed.",
        },
        date: {
          type: "string",
          description: "Optional date as yyyy-mm-dd. Defaults to today in UTC.",
        },
        session: {
          type: "string",
          description:
            "Optional OpenCode session id. Prefer omitting so the calling session is used.",
        },
      },
      required: ["question", "answer"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { question?: unknown; answer?: unknown; date?: unknown; session?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_decide from the chief session, or pass session explicitly.",
        )
      }
      const result = await decideSessionBrief(store, sessionID, {
        question: input.question !== undefined ? String(input.question) : undefined,
        answer: input.answer !== undefined ? String(input.answer) : undefined,
        date: input.date !== undefined ? String(input.date) : undefined,
      })
      return { content: formatDecide(result) }
    },
  }
}

export type GrillResult = {
  session: string
  grill: GrillMark
  reason?: string
}

const NOTHING_TO_DECIDE = /nothing to decide/i

export async function grillSessionBrief(
  store: Store,
  sessionID: string,
  input: { status?: string; reason?: string },
): Promise<GrillResult> {
  const brief = await openBriefForWrite(store, sessionID)
  const status = String(input.status ?? "").trim()
  if (!isGrillMark(status)) {
    throw new Error('brief_grill status must be "confirmed" or "skipped".')
  }
  const reason = oneLine(input.reason ?? "")
  if (status === "skipped" && !reason) {
    throw new Error("brief_grill skipped requires a one-line reason.")
  }
  if (status === "confirmed" && brief.decisions.length === 0) {
    if (!reason || !NOTHING_TO_DECIDE.test(reason)) {
      throw new Error(
        "brief_grill confirmed needs at least one ## Decisions line, unless the reason says the user confirmed there was nothing to decide.",
      )
    }
  }
  await saveSessionBrief(store, {
    ...brief,
    grill: status,
    grillReason: reason || undefined,
  })
  return { session: brief.session, grill: status, reason: reason || undefined }
}

export function formatGrill(result: GrillResult) {
  const reason = result.reason ? ` Reason: ${result.reason}.` : ""
  return `Session brief ${result.session} grill is ${result.grill}.${reason}`
}

export function briefGrillTool(store: Store) {
  return {
    name: "brief_grill",
    description:
      "Mark the session grill confirmed or skipped. Confirmed is refused when ## Decisions is empty, unless the reason says the user confirmed there was nothing to decide. Skipped requires a one-line reason. When features.grill is on, task_open refuses until this mark is confirmed or skipped.",
    input: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: 'confirmed or skipped.',
        },
        reason: {
          type: "string",
          description:
            "Required for skipped. Required for confirmed when ## Decisions is empty. One line.",
        },
        session: {
          type: "string",
          description:
            "Optional OpenCode session id. Prefer omitting so the calling session is used.",
        },
      },
      required: ["status"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { status?: unknown; reason?: unknown; session?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_grill from the chief session, or pass session explicitly.",
        )
      }
      const result = await grillSessionBrief(store, sessionID, {
        status: input.status !== undefined ? String(input.status) : undefined,
        reason: input.reason !== undefined ? String(input.reason) : undefined,
      })
      return { content: formatGrill(result) }
    },
  }
}

export function briefResumeTool(store: Store) {
  return {
    name: "brief_resume",
    description: `Attach the current chief OpenCode session to an existing open session brief so work continues across chats without growing one transcript forever. Regenerates the ## Tasks checklist from bound task records. Pass slug to pick a brief; omit slug to attach to the latest open brief. Creates nothing — use brief_ensure to start a new brief.`,
    input: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "Durable brief slug to resume. Omit to resume the most recently updated open brief.",
        },
        session: {
          type: "string",
          description:
            "Optional OpenCode session id. Prefer omitting so the calling session is used.",
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { slug?: unknown; session?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_resume from the chief session, or pass session explicitly.",
        )
      }
      const result = await resumeSessionBrief(store, sessionID, {
        slug: input.slug !== undefined ? String(input.slug) : undefined,
      })
      return { content: formatResume(result, store.stateDir) }
    },
  }
}

// Append is now a sync from task records. Prefer task_open (writes the task, then syncs).
// Kept for callers that already wrote the task file. Refuses a closed brief or duplicate id.
export async function appendSessionTask(
  store: Store,
  sessionID: string,
  entry: SessionTaskEntry,
): Promise<SessionBrief> {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) {
    throw new Error(
      `No session brief for ${sessionID}. Call brief_ensure first, then task_open.`,
    )
  }
  if (brief.status === "closed") {
    throw new Error(
      `Session brief ${brief.session} is closed. Open a new chief session (or reopen the brief) before adding tasks.`,
    )
  }
  if (brief.tasks.some((task) => task.id === entry.id)) {
    throw new Error(`Task ${entry.id} is already on the session brief for ${brief.session}.`)
  }
  const synced = await syncSessionChecklist(store, brief.session)
  if (!synced) throw new Error(`No session brief for ${sessionID}.`)
  // If the task file is not bound yet, fall back to writing the entry then syncing again after bind.
  if (!synced.tasks.some((task) => task.id === entry.id)) {
    return saveSessionBrief(store, {
      ...synced,
      tasks: [...synced.tasks, { ...entry, open: entry.open !== false }],
    })
  }
  return synced
}

export async function updateSessionTask(
  store: Store,
  sessionID: string,
  taskId: string,
  patch: Partial<SessionTaskEntry>,
): Promise<SessionBrief> {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) throw new Error(`No session brief for ${sessionID}.`)
  const index = brief.tasks.findIndex((task) => task.id === taskId)
  if (index < 0) throw new Error(`Task ${taskId} is not on the session brief for ${brief.session}.`)
  if (patch.open === false) {
    const prior = brief.tasks[index]
    const closing: SessionTaskEntry = {
      ...prior,
      ...patch,
      id: taskId,
      open: false,
      status: patch.status ?? prior.status ?? "done",
    }
    const synced = await syncSessionChecklist(store, brief.session, { closing })
    if (!synced) throw new Error(`No session brief for ${sessionID}.`)
    return synced
  }
  const synced = await syncSessionChecklist(store, brief.session)
  if (!synced) throw new Error(`No session brief for ${sessionID}.`)
  return synced
}

export type ResolvedBrief = {
  source: "session" | "legacy"
  path: string
  // Text shaped like a legacy brief for gates / verify / hand-off (Goal/Scope/Done when).
  text: string
  entry?: SessionTaskEntry
  sessionBrief?: SessionBrief
}

// Build a child-facing slice: session Goal/Scope plus this task's Done when and AC (not sibling tasks).
export function taskSliceText(brief: SessionBrief, entry: SessionTaskEntry) {
  const lines = [
    `# ${entry.id} ${entry.title}`,
    `Goal: ${brief.goal ?? ""}`,
    ...(brief.pointers ? [`Pointers: ${brief.pointers}`] : []),
    ...(brief.ruledOut ? [`Ruled out: ${brief.ruledOut}`] : []),
    `Scope: ${brief.scope ?? ""}`,
    ...(entry.doneWhen ? [`Done when: ${entry.doneWhen}`] : []),
    ...(entry.ac ? [`AC: ${entry.ac}`] : []),
    ...(formatSeams(entry.seams) ? [`Seams: ${formatSeams(entry.seams)}`] : []),
    "",
  ]
  return lines.join("\n")
}

// Dual-read: prefer the session brief + task record when brief_session is set; else legacy briefs/<id>.md.
// Task Done when / AC win over a stale checklist line (tasks are authoritative).
export async function resolveTaskBrief(
  store: Store,
  taskId: string,
  briefSession: string | undefined,
): Promise<ResolvedBrief | undefined> {
  if (briefSession) {
    const sessionBrief = await findSessionBrief(store, briefSession)
    if (sessionBrief) {
      const task = await loadTask(store, taskId)
      let entry = sessionBrief.tasks.find((item) => item.id === taskId)
      if (!entry && task && taskBoundToBrief(task, sessionBrief)) {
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
          source: "session",
          path: sessionBriefPath(store, sessionBrief.session),
          text: taskSliceText(sessionBrief, entry),
          entry,
          sessionBrief,
        }
      }
    }
  }
  const legacyPath = store.file("briefs", `${taskId}.md`)
  const text = await readFile(legacyPath, "utf8").catch(() => undefined)
  if (text === undefined) return undefined
  return { source: "legacy", path: legacyPath, text }
}

export type CloseBriefResult = {
  session: string
  path: string
  /** True when this call wrote status: closed. False when the brief was already closed. */
  archived: boolean
  alreadyClosed: boolean
  openTasks: string[]
  retroSkipped?: boolean
}

const RETRO_LINE = /^Retro:\s+\S.*$/m

/** Retro line outside the generated checklist. A line inside the markers does not count. */
export function retroLineOf(body: string): string | undefined {
  const begin = body.indexOf(TASKS_BEGIN)
  const end = body.indexOf(TASKS_END)
  const outside =
    begin >= 0 && end > begin ? `${body.slice(0, begin)}\n${body.slice(end + TASKS_END.length)}` : body
  return RETRO_LINE.exec(outside)?.[0]?.trim()
}

function applyRetroLine(body: string, line: string) {
  const begin = body.indexOf(TASKS_BEGIN)
  const end = body.indexOf(TASKS_END)
  if (begin < 0 || end <= begin) {
    if (RETRO_LINE.test(body)) return body.replace(RETRO_LINE, line)
    return `${body.trimEnd()}\n\n${line}\n`
  }
  const before = body.slice(0, begin)
  const block = body.slice(begin, end + TASKS_END.length)
  const after = body.slice(end + TASKS_END.length)
  const nextAfter = RETRO_LINE.test(after) ? after.replace(RETRO_LINE, line) : `${after.trimEnd()}\n\n${line}\n`
  const nextBefore = RETRO_LINE.test(before) ? before.replace(RETRO_LINE, "") : before
  return `${nextBefore}${block}${nextAfter.startsWith("\n") ? nextAfter : `\n${nextAfter}`}`
}

// Explicit session close only — never auto-fold when the last task closes.
// Marks status closed and keeps the file; never deletes. Sweep nothing else.
// `sessionID` may be a file key, slug, or attached OpenCode session id.
export async function closeSessionBrief(
  store: Store,
  sessionID: string,
  input: { force?: boolean; retro?: boolean } = {},
): Promise<CloseBriefResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) throw new Error(`No session brief for ${sessionID}.`)
  const path = sessionBriefPath(store, brief.session)
  if (brief.status === "closed") {
    return {
      session: brief.session,
      path,
      archived: false,
      alreadyClosed: true,
      openTasks: [],
    }
  }
  const openTasks = brief.tasks.filter((task) => task.open).map((task) => task.id)
  if (openTasks.length && !input.force) {
    throw new Error(
      `Session brief ${brief.session} still has open checklist tasks (${openTasks.join(", ")}). Close those with task_close first, or pass force to archive anyway.`,
    )
  }
  const retroMissing = Boolean(input.retro) && !retroLineOf(brief.body)
  if (retroMissing && !input.force) {
    throw new Error(
      `Session brief ${brief.session} has no retro. Call brief_retro with one environment change, or with none and a reason, then call brief_close. Pass force to archive without a retro.`,
    )
  }
  const closed = await saveSessionBrief(store, { ...brief, status: "closed" })
  return {
    session: closed.session,
    path,
    archived: true,
    alreadyClosed: false,
    openTasks,
    retroSkipped: retroMissing || undefined,
  }
}

export function formatBriefClose(result: CloseBriefResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}.md`
  if (result.alreadyClosed) {
    return `Session brief ${result.session} is already closed at ${rel} (kept on disk). brief_resume will not offer it as open.`
  }
  const forced =
    result.openTasks.length > 0
      ? ` Forced with open tasks still listed: ${result.openTasks.join(", ")}.`
      : ""
  const skipped = result.retroSkipped ? " Retro skipped." : ""
  return `Archived session brief ${result.session} at ${rel} (kept on disk; status closed).${forced}${skipped} brief_resume will not offer it as open. Session close is explicit; task_close alone never archives the session brief.`
}

export function briefCloseTool(store: Store, retro = false) {
  return {
    name: "brief_close",
    description: retro
      ? `Explicitly archive the session brief for a chief OpenCode session: mark status closed and keep ${store.stateDir}/sessions/<key>.md on disk (never delete). Refuses while checklist tasks are still open unless force is set. When close.retro is on, also refuses until brief_retro has written a Retro: line. force archives and reports that the retro was skipped. brief_resume no longer offers a closed brief as open. task_close never auto-closes the session brief.`
      : `Explicitly archive the session brief for a chief OpenCode session: mark status closed and keep ${store.stateDir}/sessions/<key>.md on disk (never delete). Refuses while checklist tasks are still open unless force is set. brief_resume no longer offers a closed brief as open. task_close never auto-closes the session brief.`,
    input: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description:
            "Optional OpenCode session id, brief key, or slug. Prefer omitting so the calling session is used.",
        },
        force: {
          type: "boolean",
          description: retro
            ? "Archive even when checklist tasks are still open, or when the retro line is missing."
            : "Archive even when checklist tasks are still open.",
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { session?: unknown; force?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_close from the chief session, or pass session explicitly.",
        )
      }
      const result = await closeSessionBrief(store, sessionID, { force: input.force === true, retro })
      return { content: formatBriefClose(result, store.stateDir) }
    },
  }
}

export type RetroResult = {
  session: string
  line: string
}

export async function recordSessionRetro(
  store: Store,
  sessionID: string,
  input: { proposal?: string; none?: boolean; reason?: string },
): Promise<RetroResult> {
  const brief = await openBriefForWrite(store, sessionID)
  const proposal = oneLine(input.proposal ?? "")
  const reason = oneLine(input.reason ?? "")
  if (input.none) {
    if (!reason) throw new Error("brief_retro none requires a one-line reason.")
    if (proposal) throw new Error("brief_retro none does not take a proposal.")
  } else if (!proposal) {
    throw new Error("brief_retro requires one proposal, or none with a reason.")
  }
  const line = input.none ? `Retro: none. ${reason}` : `Retro: ${proposal}`
  const body = applyRetroLine(brief.body, line)
  await replaceBriefBody(store, brief.session, body)
  await saveSessionBrief(store, { ...brief, body })
  return { session: brief.session, line }
}

export function formatRetro(result: RetroResult) {
  return `Recorded ${result.line} on session brief ${result.session}. The user accepts or rejects the proposal. Accepting is a later task; brief_retro does not open one.`
}

export function briefRetroTool(store: Store) {
  return {
    name: "brief_retro",
    description:
      "Record one session retro on the session brief, outside the generated task markers. Pass one proposal (a check, a navigation pointer, an area note, or a standards rule), or none with a reason. Does not edit AGENTS.md, add a lint rule, or open a task. When close.retro is on, brief_close refuses until this line exists.",
    input: {
      type: "object",
      properties: {
        proposal: {
          type: "string",
          description: "One environment change to offer the user. Leave out when none is true.",
        },
        none: {
          type: "boolean",
          description: "True when the session had no environment change to propose. Requires reason.",
        },
        reason: {
          type: "string",
          description: "Required when none is true: why there is nothing to change.",
        },
        session: {
          type: "string",
          description:
            "Optional OpenCode session id, brief key, or slug. Prefer omitting so the calling session is used.",
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { proposal?: unknown; none?: unknown; reason?: unknown; session?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_retro from the chief session, or pass session explicitly.",
        )
      }
      const result = await recordSessionRetro(store, sessionID, {
        proposal: input.proposal !== undefined ? String(input.proposal) : undefined,
        none: input.none === true,
        reason: input.reason !== undefined ? String(input.reason) : undefined,
      })
      return { content: formatRetro(result) }
    },
  }
}

export type CloseBriefOption = {
  key: string
  slug?: string
  title: string
  openTaskCount: number
}

/** Open session briefs for the /chief-close-brief pick list. */
export async function listCloseableBriefs(store: Store): Promise<CloseBriefOption[]> {
  const briefs = await listSessionBriefs(store)
  return briefs
    .filter((brief) => brief.status === "open")
    .sort((a, b) => {
      if (a.updated < b.updated) return 1
      if (a.updated > b.updated) return -1
      return b.session.localeCompare(a.session)
    })
    .map((brief) => ({
      key: brief.session,
      slug: brief.slug,
      title: brief.title,
      openTaskCount: brief.tasks.filter((task) => task.open).length,
    }))
}

const BRIEF_FORCE_FIELD: FormStringField = {
  key: "force",
  type: "string",
  title: "Force archive?",
  description: "Set to yes only when open checklist tasks remain and you still want to archive the brief.",
  default: "no",
  options: [
    {
      value: "no",
      label: "No — require checklist clear",
      description: "Refuse while any checklist task is still open.",
    },
    {
      value: "yes",
      label: "Yes — archive anyway",
      description: "Archive with open checklist tasks still listed. Does not close those tasks.",
    },
  ],
}

export const CLOSE_BRIEF_FORM: FormDef = {
  title: "Archive a session brief",
  fields: [
    {
      key: "brief",
      type: "string",
      title: "Session brief",
      description: "Pick an open session brief to archive (slug, title, open task count).",
      default: "",
    },
    BRIEF_FORCE_FIELD,
  ],
}

export function closeBriefPickForm(briefs: CloseBriefOption[]): FormDef {
  const options = briefs.map((brief) => {
    const slug = brief.slug ?? brief.key
    const openBit =
      brief.openTaskCount === 1 ? "1 open task" : `${brief.openTaskCount} open tasks`
    return {
      value: brief.key,
      label: `${slug} — ${brief.title}`,
      description: openBit,
    }
  })
  return {
    title: "Archive a session brief",
    fields: [
      {
        key: "brief",
        type: "string",
        title: "Session brief",
        description: "Pick an open session brief to archive (slug, title, open task count).",
        default: options[0]?.value ?? "",
        options,
      },
      BRIEF_FORCE_FIELD,
    ],
  }
}

export type CloseBriefChoice = { brief: string; force: boolean } | "cancel"

export function closeBriefOf(answer: { brief?: unknown; force?: unknown }): Exclude<CloseBriefChoice, "cancel"> {
  const brief = String(answer.brief ?? "").trim()
  const forceRaw = String(answer.force ?? "no").trim().toLowerCase()
  const force = forceRaw === "yes" || forceRaw === "true" || forceRaw === "force" || forceRaw === "--force"
  return { brief, force }
}

/**
 * Parse `/chief-close-brief <slug|session> [force]` from the slash-command prompt text.
 * Returns undefined when there is no brief ref, so the pick list can ask.
 */
export function parseCloseBriefArgs(text: unknown): Exclude<CloseBriefChoice, "cancel"> | undefined {
  const raw = String(text ?? "").trim()
  if (!raw) return undefined
  const tokens = raw.split(/\s+/).filter(Boolean)
  let force = false
  let brief = ""
  for (const token of tokens) {
    const lower = token.toLowerCase()
    if (
      lower === "force" ||
      lower === "--force" ||
      lower === "force=yes" ||
      lower === "force=true" ||
      lower === "--force=true"
    ) {
      force = true
      continue
    }
    if (!brief && isSessionId(token)) {
      brief = token
      continue
    }
  }
  if (!brief) return undefined
  return { brief, force }
}

export const CLOSE_BRIEF_NO_REF_MESSAGE =
  "No session brief was given, so nothing was archived. Pass one as `/chief-close-brief <slug>` (or `/chief close-brief <slug>`), optionally with `force`, or pick a brief from the form."

export const CLOSE_BRIEF_NO_OPEN_MESSAGE =
  "No open session briefs to archive. Create one with `brief_ensure`, or pass `/chief-close-brief <slug>` for a brief that still exists."

export type CommandDelivery = "steer" | "queue"

export function closeBriefCommand(
  store: Store | undefined,
  say: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>,
  ask: (sessionID: string, form: FormDef) => Promise<CloseBriefChoice>,
  retro = false,
) {
  return {
    name: "chief-close-brief",
    description:
      "Archive a session brief: mark status closed and keep the file on disk (never delete). "
      + "Pass the slug or session key (`/chief-close-brief <slug>`, also `/chief close-brief <slug>`); without an argument a pick list of open briefs asks. "
      + "Refuses while checklist tasks are still open unless force. "
      + (retro ? "When close.retro is on, also refuses until brief_retro has written a Retro: line. force archives and reports that the retro was skipped. " : "")
      + "brief_resume no longer offers a closed brief.",
    execute: async (input: { sessionID: string; delivery?: CommandDelivery; prompt?: { text?: string } }) => {
      const { sessionID, delivery } = input
      try {
        if (!store) {
          await say(sessionID, "No home repo was found, so nothing was archived.", delivery)
          return
        }
        const fromPrompt = parseCloseBriefArgs(input.prompt?.text)
        let choice: CloseBriefChoice
        if (fromPrompt) {
          choice = fromPrompt
        } else {
          const open = await listCloseableBriefs(store)
          if (!open.length) {
            await say(sessionID, CLOSE_BRIEF_NO_OPEN_MESSAGE, delivery)
            return
          }
          await say(
            sessionID,
            "Asking which session brief to archive… Pick one from the list, or cancel and run `/chief-close-brief <slug>` (or `/chief close-brief <slug>`).",
            delivery,
          )
          try {
            choice = await ask(sessionID, closeBriefPickForm(open))
          } catch (error) {
            await say(
              sessionID,
              `Could not ask which session brief to archive (${error instanceof Error ? error.message : String(error)}). Pass a slug as /chief-close-brief <slug>.`,
              delivery,
            )
            return
          }
        }
        if (choice === "cancel") {
          await say(
            sessionID,
            "Left the session brief open. Confirm the form to archive, or pass `/chief-close-brief <slug>`.",
            delivery,
          )
          return
        }
        if (!choice.brief.trim()) {
          await say(sessionID, CLOSE_BRIEF_NO_REF_MESSAGE, delivery)
          return
        }
        try {
          const result = await closeSessionBrief(store, choice.brief, { force: choice.force, retro })
          await say(sessionID, formatBriefClose(result, store.stateDir), delivery)
        } catch (error) {
          await say(sessionID, error instanceof Error ? error.message : String(error), delivery)
        }
      } catch (error) {
        await say(
          sessionID,
          `chief-close-brief failed: ${error instanceof Error ? error.message : String(error)}`,
          delivery,
        )
      }
    },
  }
}

export type MigrateResult = {
  session: string
  path: string
  linked: string[]
  skipped: string[]
  removedLegacy: string[]
  created: boolean
}

// One-shot migrate: ensure session brief, link open tasks that still use legacy briefs/<id>.md.
// Does not silently delete legacy files unless cleanup is set.
export async function migrateLegacyBriefs(
  store: Store,
  sessionID: string,
  input: { title?: string; cleanup?: boolean } = {},
): Promise<MigrateResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const ensured = await ensureSessionBrief(store, sessionID, { title: input.title })
  let brief = (await findSessionBrief(store, sessionID))!
  const linked: string[] = []
  const skipped: string[] = []
  const removedLegacy: string[] = []

  const names = await readdir(store.file("briefs")).catch(() => [] as string[])
  const legacyIds = names
    .filter((name) => name.endsWith(".md") && !name.startsWith("_"))
    .map((name) => name.slice(0, -3))

  const tasks = await listTasks(store)
  const byId = new Map(tasks.map((task) => [task.task, task]))

  for (const id of legacyIds) {
    const task = byId.get(id)
    if (!task) {
      skipped.push(`${id} (no task record)`)
      continue
    }
    if (task.briefSession) {
      // brief_session stores the file key (slug when set); also accept an attached OpenCode id.
      const bound = await findSessionBrief(store, task.briefSession)
      skipped.push(
        bound && bound.session === brief.session
          ? `${id} (already bound)`
          : `${id} (bound to another session ${task.briefSession})`,
      )
      continue
    }
    if (task.status === "done") {
      skipped.push(`${id} (done; leave folded wiki history alone)`)
      continue
    }
    if (brief.tasks.some((entry) => entry.id === id)) {
      skipped.push(`${id} (already on checklist)`)
      continue
    }

    const legacyPath = store.file("briefs", `${id}.md`)
    const text = await readFile(legacyPath, "utf8").catch(() => undefined)
    if (text === undefined) {
      skipped.push(`${id} (missing file)`)
      continue
    }
    const headings = briefHeadings(text)
    if (!brief.goal && headings.goal) brief = { ...brief, goal: headings.goal }
    if (!brief.scope && headings.scope) brief = { ...brief, scope: headings.scope }
    if (!brief.pointers) {
      const pointers = /^Pointers:[ \t]*(.*)$/im.exec(text)?.[1]?.trim()
      if (pointers) brief = { ...brief, pointers }
    }
    const title = task.title || /^#\s+(.+)$/m.exec(text)?.[1]?.trim() || id
    // Match task_open: brief_session is the session brief file key; Done when lives on the task.
    await upsertTask(
      store,
      id,
      {
        briefSession: brief.session,
        title,
        ...(headings.doneWhen ? { doneWhen: headings.doneWhen } : {}),
      },
      { skipChecklistSync: true },
    )
    linked.push(id)
    if (input.cleanup) {
      await rm(legacyPath, { force: true })
      removedLegacy.push(`${store.stateDir}/briefs/${id}.md`)
    }
  }

  // Goal/Scope may have been lifted onto the brief above; persist those, then regenerate checklist from tasks.
  if (brief.goal || brief.scope || brief.pointers) {
    await saveSessionBrief(store, brief)
  }
  await syncSessionChecklist(store, brief.session)
  const finalBrief = (await findSessionBrief(store, brief.session))!
  return {
    session: finalBrief.session,
    path: ensured.path,
    linked,
    skipped,
    removedLegacy,
    created: ensured.created,
  }
}

export function formatMigrate(result: MigrateResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}.md`
  const lines = [
    result.created
      ? `Created session brief ${result.session} at ${rel} and migrated legacy briefs.`
      : `Migrated legacy briefs onto session brief ${result.session} at ${rel}.`,
    result.linked.length ? `Linked: ${result.linked.join(", ")}` : "Linked: (none)",
    result.skipped.length ? `Skipped: ${result.skipped.join("; ")}` : undefined,
    result.removedLegacy.length
      ? `Removed legacy files: ${result.removedLegacy.join(", ")}`
      : "Legacy brief files left on disk (pass cleanup to remove after linking).",
    "New work: call brief_ensure + task_open. Do not write new briefs/<id>.md files. The ## Tasks checklist is generated from task records.",
  ]
  return lines.filter(Boolean).join("\n")
}

export function briefMigrateTool(store: Store) {
  return {
    name: "brief_migrate",
    description: `One-shot migrate: create or load the session brief for this chief session, link open tasks that still use ${store.stateDir}/briefs/<id>.md, copy Goal/Scope onto the session brief and Done when onto the task record, then regenerate the checklist. Does not delete legacy files unless cleanup is true. Closed tasks left alone.`,
    input: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Optional OpenCode session id. Prefer omitting so the calling session is used.",
        },
        title: {
          type: "string",
          description: "Title when creating the session brief.",
        },
        cleanup: {
          type: "boolean",
          description: "When true, delete each legacy briefs/<id>.md after linking it.",
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: BriefEnsureContext) => {
      const input = (raw ?? {}) as { session?: unknown; title?: unknown; cleanup?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call brief_migrate from the chief session, or pass session explicitly.",
        )
      }
      const result = await migrateLegacyBriefs(store, sessionID, {
        title: input.title !== undefined ? String(input.title) : undefined,
        cleanup: input.cleanup === true,
      })
      return { content: formatMigrate(result, store.stateDir) }
    },
  }
}

// Keep the session checklist aligned whenever checklist-visible task fields change.
onTaskWrite(async (store, file, _before, options) => {
  if (options.skipChecklistSync || !file.briefSession) return
  await syncSessionChecklist(store, file.briefSession)
})
