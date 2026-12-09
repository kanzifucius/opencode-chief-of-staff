import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import type { Store } from "./state.ts"

// One session brief per chief OpenCode session. Keyed by sessionID under sessions/<id>.md.
// Task runtime fields stay on tasks/<id>.md; the checklist here is the human/chief view.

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
  session: string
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

// OpenCode session ids are branded strings (typically ses_…); keep path-safe and non-empty.
export function isSessionId(id: string) {
  const trimmed = id.trim()
  return trimmed.length > 0 && trimmed.length < 200 && !/[\/\\\0]/.test(trimmed) && !trimmed.includes("..")
}

export const SESSION_BRIEF_TEMPLATE = `---
session: <opencode-session-id>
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
One chief session maps to exactly one session brief; call \`brief_ensure\` once, then \`task_open\` to append tasks.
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
  const title =
    meta.title ||
    /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ||
    session
  const status: SessionBriefStatus =
    meta.status && isStatus(meta.status) ? meta.status : "open"
  return {
    session: meta.session || session,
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
  const lines = [
    "---",
    `session: ${brief.session}`,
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

export async function saveSessionBrief(store: Store, brief: SessionBrief) {
  await mkdir(store.file("sessions"), { recursive: true })
  const next = { ...brief, updated: new Date().toISOString() }
  await writeFile(sessionBriefPath(store, brief.session), renderSessionBrief(next))
  return next
}

export type EnsureResult = {
  session: string
  title: string
  path: string
  created: boolean
  status: SessionBriefStatus
}

// Create or load the one brief for this chief session. Refuses nothing on reload; never creates a second file.
export async function ensureSessionBrief(
  store: Store,
  sessionID: string,
  input: { title?: string } = {},
): Promise<EnsureResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const path = sessionBriefPath(store, sessionID)
  const existing = await loadSessionBrief(store, sessionID)
  if (existing) {
    return {
      session: existing.session,
      title: existing.title,
      path,
      created: false,
      status: existing.status,
    }
  }
  const title = (input.title ?? "").trim() || "Session"
  const brief: SessionBrief = {
    session: sessionID,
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
  await saveSessionBrief(store, brief)
  return { session: sessionID, title, path, created: true, status: "open" }
}

export function formatEnsure(result: EnsureResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}.md`
  if (result.created) {
    return `Created session brief for ${result.session} at ${rel}. Title: ${result.title}. Fill Goal / Scope, then call task_open to append checklist tasks. One brief per chief session.`
  }
  return `Session brief already exists for ${result.session} at ${rel} (status: ${result.status}). Title: ${result.title}. Reuse it; do not create a second brief for this session.`
}

export type BriefEnsureContext = {
  sessionID?: string
}

export function briefEnsureTool(store: Store) {
  return {
    name: "brief_ensure",
    description: `Create or load the one session brief for the current chief OpenCode session under ${store.stateDir}/sessions/<sessionID>.md. Idempotent: a second call returns the existing brief and never creates another. Keyed by the OpenCode session id only.`,
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short session outcome title used when creating the brief. Ignored when the brief already exists.",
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
      const input = (raw ?? {}) as { title?: unknown; session?: unknown }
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
      })
      return { content: formatEnsure(result, store.stateDir) }
    },
  }
}

// Append a checklist entry. Refuses a closed session brief or a duplicate task id.
export async function appendSessionTask(
  store: Store,
  sessionID: string,
  entry: SessionTaskEntry,
): Promise<SessionBrief> {
  const brief = await loadSessionBrief(store, sessionID)
  if (!brief) {
    throw new Error(
      `No session brief for ${sessionID}. Call brief_ensure first, then task_open.`,
    )
  }
  if (brief.status === "closed") {
    throw new Error(
      `Session brief ${sessionID} is closed. Open a new chief session (or reopen the brief) before adding tasks.`,
    )
  }
  if (brief.tasks.some((task) => task.id === entry.id)) {
    throw new Error(`Task ${entry.id} is already on the session brief for ${sessionID}.`)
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
  const brief = await loadSessionBrief(store, sessionID)
  if (!brief) throw new Error(`No session brief for ${sessionID}.`)
  const index = brief.tasks.findIndex((task) => task.id === taskId)
  if (index < 0) throw new Error(`Task ${taskId} is not on the session brief for ${sessionID}.`)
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
    const sessionBrief = await loadSessionBrief(store, briefSession)
    if (sessionBrief) {
      const entry = sessionBrief.tasks.find((task) => task.id === taskId)
      if (entry) {
        return {
          source: "session",
          path: sessionBriefPath(store, briefSession),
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
  deleted: boolean
  openTasks: string[]
}

// Explicit session close only — never auto-fold when the last task closes.
export async function closeSessionBrief(
  store: Store,
  sessionID: string,
  input: { force?: boolean } = {},
): Promise<CloseBriefResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const brief = await loadSessionBrief(store, sessionID)
  if (!brief) throw new Error(`No session brief for ${sessionID}.`)
  const openTasks = brief.tasks.filter((task) => task.open).map((task) => task.id)
  if (openTasks.length && !input.force) {
    throw new Error(
      `Session brief ${sessionID} still has open checklist tasks (${openTasks.join(", ")}). Close those with task_close first, or pass force to archive anyway.`,
    )
  }
  const path = sessionBriefPath(store, sessionID)
  const closed = await saveSessionBrief(store, { ...brief, status: "closed" })
  await rm(path, { force: true })
  return {
    session: closed.session,
    path,
    deleted: true,
    openTasks,
  }
}

export function formatBriefClose(result: CloseBriefResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}.md`
  const forced =
    result.openTasks.length > 0
      ? ` Forced with open tasks still listed: ${result.openTasks.join(", ")}.`
      : ""
  return `Closed session brief ${result.session} and removed ${rel}.${forced} Session close is explicit; task_close alone never deletes the session brief.`
}

export function briefCloseTool(store: Store) {
  return {
    name: "brief_close",
    description: `Explicitly close the session brief for a chief OpenCode session: mark it closed and remove ${store.stateDir}/sessions/<sessionID>.md. Refuses while checklist tasks are still open unless force is set. task_close never auto-closes the session brief.`,
    input: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description:
            "Optional OpenCode session id. Prefer omitting so the calling session is used.",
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
