import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import type { Store } from "./state.ts"
import { formatSeams, loadTask, type Seams, type TaskFile } from "./tasks.ts"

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
export const isGrillMark = (value: string): value is GrillMark =>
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

export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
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


export function taskBoundToBrief(task: TaskFile, brief: SessionBrief) {
  if (!task.briefSession) return false
  return (
    task.briefSession === brief.session ||
    task.briefSession === brief.slug ||
    brief.sessions.includes(task.briefSession)
  )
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
