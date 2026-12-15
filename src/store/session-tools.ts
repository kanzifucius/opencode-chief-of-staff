import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises"
import { readOptional } from "./optional.ts"
import { writeAtomic } from "./atomic.ts"
import { briefHeadings } from "../policy/context.ts"
import type { Store } from "./paths.ts"
import { renderTemplate } from "../templates.ts"
import { listTasks, upsertTask } from "./tasks.ts"
import {
  applyDecisionLine,
  findSessionBrief,
  isBriefSlug,
  isGrillMark,
  isSessionId,
  listSessionBriefs,
  loadSessionBrief,
  oneLine,
  parseFrontMatter,
  renderDecisionLine,
  saveSessionBrief,
  sessionBriefFile,
  withBriefLock,
  type BriefRest,
  type BriefDecision,
  type GrillMark,
  type SessionBrief,
  type SessionBriefStatus,
} from "./session-codec.ts"
import { syncSessionChecklist } from "./session-checklist.ts"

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
        return toEnsureResult(withSlug, await sessionBriefFile(store, withSlug.session), false, attached)
      }
      await syncSessionChecklist(store, brief.session)
      return toEnsureResult(brief, await sessionBriefFile(store, brief.session), false, attached)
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
      return toEnsureResult(brief, await sessionBriefFile(store, brief.session), false, attached)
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
    return toEnsureResult(saved, await sessionBriefFile(store, saved.session), true, true)
  }

  if (mine) {
    const { brief, attached } = await attachOpenCodeSession(store, mine, sessionID)
    await syncSessionChecklist(store, brief.session)
    return toEnsureResult(brief, await sessionBriefFile(store, brief.session), false, attached)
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
  return toEnsureResult(saved, await sessionBriefFile(store, saved.session), true, true)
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
    return toEnsureResult(mine, await sessionBriefFile(store, mine.session), false, false)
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
  return toEnsureResult(brief, await sessionBriefFile(store, brief.session), false, attached)
}

export function formatEnsure(result: EnsureResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}/brief.md`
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
    description: renderTemplate("tools/brief-ensure.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: renderTemplate("tools/brief-ensure-title.md"),
        },
        slug: {
          type: "string",
          description: renderTemplate("tools/brief-ensure-slug.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/brief-ensure-session.md"),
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

export async function openBriefForWrite(store: Store, sessionID: string) {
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
  const path = await sessionBriefFile(store, session)
  const existing = await readFile(path, "utf8")
  const parsed = parseFrontMatter(existing)
  const header = existing.slice(0, existing.length - parsed.body.length)
  await writeAtomic(path, `${header}${body.trimEnd()}\n`)
}

export type DecideResult = {
  session: string
  decision: BriefDecision
}

export function decideSessionBrief(store: Store, sessionID: string, ...rest: BriefRest<typeof decideSessionBriefLocked>) {
  return withBriefLock(store, sessionID, () => decideSessionBriefLocked(store, sessionID, ...rest))
}

async function decideSessionBriefLocked(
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
    description: renderTemplate("tools/brief-decide.md"),
    input: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: renderTemplate("tools/brief-decide-question.md"),
        },
        answer: {
          type: "string",
          description: renderTemplate("tools/brief-decide-answer.md"),
        },
        date: {
          type: "string",
          description: renderTemplate("tools/brief-decide-date.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/brief-session.md"),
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

export function grillSessionBrief(store: Store, sessionID: string, ...rest: BriefRest<typeof grillSessionBriefLocked>) {
  return withBriefLock(store, sessionID, () => grillSessionBriefLocked(store, sessionID, ...rest))
}

async function grillSessionBriefLocked(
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
    description: renderTemplate("tools/brief-grill.md"),
    input: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: renderTemplate("tools/brief-grill-status.md"),
        },
        reason: {
          type: "string",
          description: renderTemplate("tools/brief-grill-reason.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/brief-session.md"),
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
    description: renderTemplate("tools/brief-resume.md"),
    input: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: renderTemplate("tools/brief-resume-slug.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/brief-session.md"),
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


