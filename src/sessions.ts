import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { briefHeadings } from "./context.ts"
import type { FormDef, FormStringField } from "./forms.ts"
import type { Store } from "./state.ts"
import { listTasks, upsertTask } from "./tasks.ts"

// One durable session brief, stored under sessions/<key>.md.
// The file key (`session`) is either a human slug (preferred for multi-chat work) or the first
// OpenCode session id. Several OpenCode chief chats may attach via `sessions:`; task files still
// point at the file key through brief_session. Task runtime fields stay on tasks/<id>.md.

export type SessionBriefStatus = "open" | "closed"

export type SessionTaskEntry = {
  id: string
  title: string
  open: boolean
  // Optional lines nested under the checklist item (Done when / AC / status).
  doneWhen?: string
  ac?: string
  status?: string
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
  tasks: SessionTaskEntry[]
  body: string
}

const STATUSES: readonly SessionBriefStatus[] = ["open", "closed"]
const isStatus = (value: string): value is SessionBriefStatus =>
  (STATUSES as readonly string[]).includes(value)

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

## Tasks
- [ ] \`task-id\` — Short task title
  Done when: \`npm test -- something\`
  AC: WHEN … the system SHALL …

Prefer checklist tasks over \`## Phases\` on legacy per-task briefs. Acceptance criteria live on the task entry here.
Call \`brief_ensure\` (optional \`slug\`) once, then \`task_open\` to append tasks. A new chief chat resumes the same brief with \`brief_resume\` (or \`brief_ensure\` with the same slug) so the transcript can reset without losing the checklist.
`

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

function headingValue(body: string, name: string): string | undefined {
  const match = new RegExp(`^${name}:\\s*(.*)$`, "im").exec(body)
  return match?.[1]?.trim() || undefined
}

const TASK_ITEM = /^[-*+]\s+\[([ xX])\]\s+`([^`]+)`\s*(?:—|-)?\s*(.*)$/
const NESTED = /^\s{2,}(Done when|AC|status):\s*(.*)$/i

// Checklist under ## Tasks until the next ## heading.
export function tasksOf(body: string): SessionTaskEntry[] {
  const start = /^##\s+Tasks\s*$/im.exec(body)
  if (!start || start.index === undefined) return []
  const after = body.slice(start.index + start[0].length)
  const end = /^##\s+/m.exec(after)
  const section = (end ? after.slice(0, end.index) : after).trimEnd()
  const tasks: SessionTaskEntry[] = []
  let current: SessionTaskEntry | undefined
  for (const raw of section.split("\n")) {
    const line = raw.replace(/\s+$/, "")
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
    else if (key === "status") current.status = value
  }
  return tasks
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
    tasks: tasksOf(body),
    body: body.trim() ? body : `# ${title}\n`,
  }
}

function renderTaskEntry(entry: SessionTaskEntry) {
  const mark = entry.open ? " " : "x"
  const lines = [`- [${mark}] \`${entry.id}\` — ${entry.title}`]
  if (entry.doneWhen) lines.push(`  Done when: ${entry.doneWhen}`)
  if (entry.ac) lines.push(`  AC: ${entry.ac}`)
  if (entry.status) lines.push(`  status: ${entry.status}`)
  return lines.join("\n")
}

function renderBody(brief: SessionBrief) {
  const lines = [
    `# ${brief.title}`,
    `Goal: ${brief.goal ?? ""}`,
    `Pointers: ${brief.pointers ?? ""}`,
    `Ruled out: ${brief.ruledOut ?? ""}`,
    `Scope: ${brief.scope ?? ""}`,
    ...(brief.doneWhen !== undefined && brief.doneWhen !== "" ? [`Done when: ${brief.doneWhen}`] : []),
    "",
    "## Tasks",
    ...brief.tasks.map(renderTaskEntry),
    "",
  ]
  return lines.join("\n")
}

export function renderSessionBrief(brief: SessionBrief) {
  const sessions =
    brief.sessions.length > 0 ? brief.sessions : [brief.session]
  const lines = [
    "---",
    `session: ${brief.session}`,
    ...(brief.slug ? [`slug: ${brief.slug}`] : []),
    `sessions: ${sessions.join(", ")}`,
    `title: ${brief.title}`,
    `status: ${brief.status}`,
    `updated: ${brief.updated}`,
    "---",
    "",
    renderBody(brief).trimEnd(),
    "",
  ]
  return lines.join("\n")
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
    if (!name.endsWith(".md") || name.startsWith("_")) continue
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

export async function saveSessionBrief(store: Store, brief: SessionBrief) {
  await mkdir(store.file("sessions"), { recursive: true })
  const sessions =
    brief.sessions.length > 0 ? [...new Set(brief.sessions)] : [brief.session]
  const next = { ...brief, sessions, updated: new Date().toISOString() }
  await writeFile(sessionBriefPath(store, brief.session), renderSessionBrief(next))
  return next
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
        return toEnsureResult(withSlug, sessionBriefPath(store, withSlug.session), false, attached)
      }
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
      tasks: [],
      body: "",
    }
    const saved = await saveSessionBrief(store, brief)
    return toEnsureResult(saved, sessionBriefPath(store, saved.session), true, true)
  }

  if (mine) {
    const { brief, attached } = await attachOpenCodeSession(store, mine, sessionID)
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
    tasks: [],
    body: "",
  }
  const saved = await saveSessionBrief(store, brief)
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
    description: `Create or load a session brief under ${store.stateDir}/sessions/<key>.md for the current chief OpenCode session. Idempotent for that chat. Optional slug names the file and lets later chief chats attach with the same slug (or brief_resume) so the checklist spans multiple transcripts.`,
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

export function briefResumeTool(store: Store) {
  return {
    name: "brief_resume",
    description: `Attach the current chief OpenCode session to an existing open session brief so work continues across chats without growing one transcript forever. Pass slug to pick a brief; omit slug to attach to the latest open brief. Creates nothing — use brief_ensure to start a new brief.`,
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

// Append a checklist entry. Refuses a closed session brief or a duplicate task id.
// `sessionID` may be a file key, slug, or attached OpenCode session id.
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
  return saveSessionBrief(store, {
    ...brief,
    tasks: [...brief.tasks, { ...entry, open: entry.open !== false }],
  })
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
  const tasks = brief.tasks.map((task, i) => (i === index ? { ...task, ...patch, id: task.id } : task))
  return saveSessionBrief(store, { ...brief, tasks })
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
    "",
  ]
  return lines.join("\n")
}

// Dual-read: prefer the session brief entry when the task has brief_session; else legacy briefs/<id>.md.
export async function resolveTaskBrief(
  store: Store,
  taskId: string,
  briefSession: string | undefined,
): Promise<ResolvedBrief | undefined> {
  if (briefSession) {
    const sessionBrief = await findSessionBrief(store, briefSession)
    if (sessionBrief) {
      const entry = sessionBrief.tasks.find((task) => task.id === taskId)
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
}

// Explicit session close only — never auto-fold when the last task closes.
// Marks status closed and keeps the file; never deletes. Sweep nothing else.
// `sessionID` may be a file key, slug, or attached OpenCode session id.
export async function closeSessionBrief(
  store: Store,
  sessionID: string,
  input: { force?: boolean } = {},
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
  const closed = await saveSessionBrief(store, { ...brief, status: "closed" })
  return {
    session: closed.session,
    path,
    archived: true,
    alreadyClosed: false,
    openTasks,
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
  return `Archived session brief ${result.session} at ${rel} (kept on disk; status closed).${forced} brief_resume will not offer it as open. Session close is explicit; task_close alone never archives the session brief.`
}

export function briefCloseTool(store: Store) {
  return {
    name: "brief_close",
    description: `Explicitly archive the session brief for a chief OpenCode session: mark status closed and keep ${store.stateDir}/sessions/<key>.md on disk (never delete). Refuses while checklist tasks are still open unless force is set. brief_resume no longer offers a closed brief as open. task_close never auto-closes the session brief.`,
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
          description: "Archive even when checklist tasks are still open.",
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
      const result = await closeSessionBrief(store, sessionID, { force: input.force === true })
      return { content: formatBriefClose(result, store.stateDir) }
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
) {
  return {
    name: "chief-close-brief",
    description:
      "Archive a session brief: mark status closed and keep the file on disk (never delete). "
      + "Pass the slug or session key (`/chief-close-brief <slug>`, also `/chief close-brief <slug>`); without an argument a pick list of open briefs asks. "
      + "Refuses while checklist tasks are still open unless force. brief_resume no longer offers a closed brief.",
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
          const result = await closeSessionBrief(store, choice.brief, { force: choice.force })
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
      const pointers = /^Pointers:\s*(.*)$/im.exec(text)?.[1]?.trim()
      if (pointers) brief = { ...brief, pointers }
    }
    const title = task.title || /^#\s+(.+)$/m.exec(text)?.[1]?.trim() || id
    brief = {
      ...brief,
      tasks: [
        ...brief.tasks,
        {
          id,
          title,
          open: true,
          doneWhen: headings.doneWhen,
          status: task.status,
        },
      ],
    }
    // Match task_open: brief_session is the session brief file key (slug when durable).
    await upsertTask(store, id, { briefSession: brief.session, title })
    linked.push(id)
    if (input.cleanup) {
      await rm(legacyPath, { force: true })
      removedLegacy.push(`${store.stateDir}/briefs/${id}.md`)
    }
  }

  await saveSessionBrief(store, brief)
  return {
    session: brief.session,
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
    "New work: call brief_ensure + task_open. Do not write new briefs/<id>.md files.",
  ]
  return lines.filter(Boolean).join("\n")
}

export function briefMigrateTool(store: Store) {
  return {
    name: "brief_migrate",
    description: `One-shot migrate: create or load the session brief for this chief session, link open tasks that still use ${store.stateDir}/briefs/<id>.md, and copy Goal/Scope/Done when onto checklist entries. Does not delete legacy files unless cleanup is true. Closed tasks left alone.`,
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
