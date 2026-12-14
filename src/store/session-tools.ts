import { readdir, readFile, rm, writeFile } from "node:fs/promises"
import { briefHeadings } from "../policy/context.ts"
import type { Store } from "./paths.ts"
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
  sessionBriefPath,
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
