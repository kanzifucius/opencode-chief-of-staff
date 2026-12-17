import { writeAtomic } from "./atomic.ts"
import type { Store } from "./paths.ts"
import { renderTemplate } from "../templates.ts"
import {
  applyDecisionLine,
  applySection,
  sectionOf,
  findSessionDoc,
  isDocSlug,
  isGrillMark,
  isSessionId,
  listSessionDocs,
  oneLine,
  renderDecisionLine,
  saveSessionDoc,
  sessionDocFile,
  withDocLock,
  type DocRest,
  type DocDecision,
  type GrillMark,
  type SessionDoc,
  type SessionDocStatus,
} from "./session-codec.ts"
import { syncSessionChecklist } from "./session-checklist.ts"
import { writeAdr, writeGlossaryTerm, type DocWiki } from "./session-wiki.ts"

export type EnsureResult = {
  session: string
  slug?: string
  title: string
  path: string
  created: boolean
  attached: boolean
  status: SessionDocStatus
  sessions: string[]
}

async function attachOpenCodeSession(
  store: Store,
  doc: SessionDoc,
  sessionID: string,
): Promise<{ doc: SessionDoc; attached: boolean }> {
  if (doc.sessions.includes(sessionID) || doc.session === sessionID) {
    return { doc, attached: false }
  }
  if (doc.status === "closed") {
    throw new Error(
      `Session ${doc.session} is closed. Create a new session (or reopen) before attaching ${sessionID}.`,
    )
  }
  const other = await findSessionDoc(store, sessionID)
  if (other && other.status !== "closed" && other.session !== doc.session) {
    throw new Error(
      `OpenCode session ${sessionID} is already attached to session ${other.session}. One chief chat maps to one session.`,
    )
  }
  const next = await saveSessionDoc(store, {
    ...doc,
    sessions: [...doc.sessions, sessionID],
  })
  return { doc: next, attached: true }
}

function toEnsureResult(
  doc: SessionDoc,
  path: string,
  created: boolean,
  attached: boolean,
): EnsureResult {
  return {
    session: doc.session,
    slug: doc.slug,
    title: doc.title,
    path,
    created,
    attached,
    status: doc.status,
    sessions: doc.sessions,
  }
}

// Create or load a session for this chief OpenCode session. Optional slug makes the session durable
// across chats: a later chief session calls session_start with the same slug to attach.
export async function ensureSessionDoc(
  store: Store,
  sessionID: string,
  input: { title?: string; slug?: string; problem?: string; solution?: string } = {},
): Promise<EnsureResult> {
  const result = await ensureSessionDocBase(store, sessionID, input)
  const problem = input.problem?.trim()
  const solution = input.solution?.trim()
  if (!problem && !solution) return result
  // Only fill empty sections: an existing Problem or Solution is never overwritten from here.
  return withDocLock(store, result.session, async () => {
    const doc = await findSessionDoc(store, result.session)
    if (!doc || doc.status === "closed") return result
    const next = {
      ...doc,
      problem: doc.problem || problem || undefined,
      solution: doc.solution || solution || undefined,
    }
    if (next.problem !== doc.problem || next.solution !== doc.solution) await saveSessionDoc(store, next)
    return result
  })
}

async function freshKey(store: Store, base: string) {
  for (let n = 2; n < 1000; n++) {
    const key = `${base}-${n}`
    if (!(await findSessionDoc(store, key))) return key
  }
  throw new Error(`Could not allocate a new session key for ${base}.`)
}

async function ensureSessionDocBase(
  store: Store,
  sessionID: string,
  input: { title?: string; slug?: string },
): Promise<EnsureResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const slug = (input.slug ?? "").trim()
  if (slug) {
    if (!isDocSlug(slug)) {
      throw new Error(
        `"${slug}" is not a usable session slug. Use lowercase letters, digits and hyphens (e.g. ope-sprint-14).`,
      )
    }
  }

  const found = await findSessionDoc(store, sessionID)
  // A closed session no longer binds its chat: the chat may start (or attach to) another.
  const mine = found?.status === "closed" ? undefined : found
  if (slug) {
    const bySlug = await findSessionDoc(store, slug)
    if (bySlug) {
      if (mine && mine.session !== bySlug.session) {
        throw new Error(
          `OpenCode session ${sessionID} is already on session ${mine.session}; cannot also attach slug ${slug} (${bySlug.session}).`,
        )
      }
      const { doc, attached } = await attachOpenCodeSession(store, bySlug, sessionID)
      if (!doc.slug) {
        const withSlug = await saveSessionDoc(store, { ...doc, slug })
        await syncSessionChecklist(store, withSlug.session)
        return toEnsureResult(withSlug, await sessionDocFile(store, withSlug.session), false, attached)
      }
      await syncSessionChecklist(store, doc.session)
      return toEnsureResult(doc, await sessionDocFile(store, doc.session), false, attached)
    }
    if (mine) {
      if (mine.slug && mine.slug !== slug) {
        throw new Error(
          `Session ${mine.session} already has slug ${mine.slug}; cannot rename to ${slug}.`,
        )
      }
      const stamped = mine.slug
        ? mine
        : await saveSessionDoc(store, { ...mine, slug })
      const { doc, attached } = await attachOpenCodeSession(store, stamped, sessionID)
      await syncSessionChecklist(store, doc.session)
      return toEnsureResult(doc, await sessionDocFile(store, doc.session), false, attached)
    }
    const title = (input.title ?? "").trim() || slug
    const doc: SessionDoc = {
      session: slug,
      slug,
      sessions: [sessionID],
      title,
      status: "open",
      updated: new Date().toISOString(),
      problem: "",
      solution: "",
      decisions: [],
      tasks: [],
      specSeam: false,
      body: "",
    }
    const saved = await saveSessionDoc(store, doc)
    await syncSessionChecklist(store, saved.session)
    return toEnsureResult(saved, await sessionDocFile(store, saved.session), true, true)
  }

  if (mine) {
    const { doc, attached } = await attachOpenCodeSession(store, mine, sessionID)
    await syncSessionChecklist(store, doc.session)
    return toEnsureResult(doc, await sessionDocFile(store, doc.session), false, attached)
  }

  const title = (input.title ?? "").trim() || "Session"
  // The chat id is the file key of a first session. After that session closed, a fresh key keeps both on disk.
  const key = found ? await freshKey(store, sessionID) : sessionID
  const doc: SessionDoc = {
    session: key,
    sessions: [sessionID],
    title,
    status: "open",
    updated: new Date().toISOString(),
    problem: "",
    solution: "",
    decisions: [],
    tasks: [],
    specSeam: false,
    body: "",
  }
  const saved = await saveSessionDoc(store, doc)
  await syncSessionChecklist(store, saved.session)
  return toEnsureResult(saved, await sessionDocFile(store, saved.session), true, true)
}

// Attach this OpenCode session to an existing open session (by slug, or the latest open session).
export async function resumeSessionDoc(
  store: Store,
  sessionID: string,
  input: { slug?: string } = {},
): Promise<EnsureResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const slug = (input.slug ?? "").trim()
  if (slug) {
    const existing = await findSessionDoc(store, slug)
    if (!existing) {
      throw new Error(
        `No session for slug ${slug}. Call session_start with that slug to create one, or omit slug to resume the latest open session.`,
      )
    }
    return ensureSessionDoc(store, sessionID, { slug, title: existing.title })
  }

  const mine = await findSessionDoc(store, sessionID)
  if (mine && mine.status !== "closed") {
    await syncSessionChecklist(store, mine.session)
    return toEnsureResult(mine, await sessionDocFile(store, mine.session), false, false)
  }

  // Newest `updated` first. Tie-break on session key so equal timestamps (same ms) stay deterministic across hosts.
  const open = (await listSessionDocs(store))
    .filter((doc) => doc.status === "open")
    .sort((a, b) => {
      if (a.updated < b.updated) return 1
      if (a.updated > b.updated) return -1
      return b.session.localeCompare(a.session)
    })
  if (!open.length) {
    throw new Error(
      "No open session to resume. Call session_start (optionally with a slug) to create one.",
    )
  }
  const { doc, attached } = await attachOpenCodeSession(store, open[0], sessionID)
  await syncSessionChecklist(store, doc.session)
  return toEnsureResult(doc, await sessionDocFile(store, doc.session), false, attached)
}

export function formatEnsure(result: EnsureResult, stateDir = ".chief") {
  const rel = `${stateDir}/sessions/${result.session}/spec.md`
  const slugBit = result.slug ? ` Slug: ${result.slug}.` : ""
  const attachedBit = result.sessions.length
    ? ` Attached OpenCode sessions: ${result.sessions.join(", ")}.`
    : ""
  if (result.created) {
    return `Created session ${result.session} at ${rel}.${slugBit}${attachedBit} Title: ${result.title}. Fill Problem / Solution, then call task_open to append checklist tasks. Pass the same slug to session_start from a later chief chat to keep this checklist.`
  }
  if (result.attached) {
    return `Attached this chief session to session ${result.session} at ${rel} (status: ${result.status}).${slugBit}${attachedBit} Title: ${result.title}. Reuse the checklist; do not create a second session.`
  }
  return `Session ${result.session} already available at ${rel} (status: ${result.status}).${slugBit}${attachedBit} Title: ${result.title}. Reuse it; do not create a second one for this chat.`
}

export function formatResume(result: EnsureResult, stateDir = ".chief") {
  const base = formatEnsure(result, stateDir)
  if (result.created) return base
  return result.attached
    ? `Resumed session ${result.session}. ${base}`
    : `Already on session ${result.session}. ${base}`
}

export type DocEnsureContext = {
  sessionID?: string
}

export function sessionStartTool(store: Store) {
  return {
    name: "session_start",
    description: renderTemplate("tools/session-start.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: renderTemplate("tools/session-start-title.md"),
        },
        slug: {
          type: "string",
          description: renderTemplate("tools/session-start-slug.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/session-start-session.md"),
        },
        problem: {
          type: "string",
          description: renderTemplate("tools/session-start-problem.md"),
        },
        solution: {
          type: "string",
          description: renderTemplate("tools/session-start-solution.md"),
        },
        resume: {
          type: "boolean",
          description: renderTemplate("tools/session-start-resume.md"),
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: DocEnsureContext) => {
      const input = (raw ?? {}) as { title?: unknown; slug?: unknown; session?: unknown; resume?: unknown; problem?: unknown; solution?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call session_start from the chief session, or pass session explicitly.",
        )
      }
      if (input.resume === true) {
        const resumed = await resumeSessionDoc(store, sessionID, {
          slug: input.slug !== undefined ? String(input.slug) : undefined,
        })
        return { content: formatResume(resumed, store.stateDir) }
      }
      const result = await ensureSessionDoc(store, sessionID, {
        title: input.title !== undefined ? String(input.title) : undefined,
        slug: input.slug !== undefined ? String(input.slug) : undefined,
        problem: input.problem !== undefined ? String(input.problem) : undefined,
        solution: input.solution !== undefined ? String(input.solution) : undefined,
      })
      return { content: formatEnsure(result, store.stateDir) }
    },
  }
}

export async function openDocForWrite(store: Store, sessionID: string) {
  const doc = await findSessionDoc(store, sessionID)
  if (!doc) {
    throw new Error(
      `No session for ${sessionID}. Call session_start first, then session_decide.`,
    )
  }
  if (doc.status === "closed") {
    throw new Error(`Session ${doc.session} is closed. Decisions stay on the archived session.`)
  }
  return doc
}

export async function replaceDocBody(store: Store, session: string, body: string) {
  const path = await sessionDocFile(store, session)
  await writeAtomic(path, `${body.trimEnd()}\n`)
}

export type DecideResult = {
  session: string
  decision: DocDecision
  files: string[]
}

export function decideSessionDoc(store: Store, sessionID: string, ...rest: DocRest<typeof decideSessionDocLocked>) {
  return withDocLock(store, sessionID, () => decideSessionDocLocked(store, sessionID, ...rest))
}

async function decideSessionDocLocked(
  store: Store,
  sessionID: string,
  input: { question?: string; answer?: string; date?: string; term?: string; definition?: string; adr?: boolean },
  wiki?: DocWiki,
): Promise<DecideResult> {
  const doc = await openDocForWrite(store, sessionID)
  const question = oneLine(input.question ?? "")
  const answer = oneLine(input.answer ?? "")
  if (!question) throw new Error("session_decide needs a question with the answer.")
  if (!answer) throw new Error("session_decide needs an answer with the question.")
  const date = (input.date ?? "").trim() || new Date().toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("session_decide date must be yyyy-mm-dd.")
  }
  const n = doc.decisions.reduce((max, decision) => Math.max(max, decision.n), 0) + 1
  const decision = { n, question, answer, date }
  const termName = oneLine(input.term ?? "")
  const termText = oneLine(input.definition ?? "").replace(/\.+$/, "")
  if (Boolean(termName) !== Boolean(termText)) throw new Error("session_decide needs term and definition together.")
  let body = applyDecisionLine(doc.body, renderDecisionLine(decision))
  if (termName) {
    const terms = sectionOf(body, "Terms")
    body = applySection(body, "Terms", [terms, `${termName}: ${termText}.`].filter(Boolean).join("\n"))
  }
  await replaceDocBody(store, doc.session, body)
  await saveSessionDoc(store, { ...doc, body, decisions: [...doc.decisions, decision] })
  const files: string[] = []
  if (wiki && termName) {
    const file = await writeGlossaryTerm(store, wiki, doc.session, { name: termName, definition: termText })
    if (file) files.push(file)
  }
  if (wiki && input.adr) files.push(await writeAdr(store, wiki, doc.session, decision))
  return { session: doc.session, decision, files }
}

export function formatDecide(result: DecideResult) {
  const wiki = result.files.length ? ` Wrote ${result.files.join(", ")}.` : ""
  return `Recorded ${renderDecisionLine(result.decision)} on session ${result.session}.${wiki}`
}

export function sessionDecideTool(store: Store, wiki?: DocWiki) {
  return {
    name: "session_decide",
    description: renderTemplate("tools/session-decide.md"),
    input: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: renderTemplate("tools/session-decide-question.md"),
        },
        answer: {
          type: "string",
          description: renderTemplate("tools/session-decide-answer.md"),
        },
        date: {
          type: "string",
          description: renderTemplate("tools/session-decide-date.md"),
        },
        term: {
          type: "string",
          description: renderTemplate("tools/session-decide-term.md"),
        },
        definition: {
          type: "string",
          description: renderTemplate("tools/session-decide-definition.md"),
        },
        adr: {
          type: "boolean",
          description: renderTemplate("tools/session-decide-adr.md"),
        },
        grill: {
          type: "string",
          description: renderTemplate("tools/session-decide-grill.md"),
        },
        reason: {
          type: "string",
          description: renderTemplate("tools/session-decide-reason.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/session-key.md"),
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: DocEnsureContext) => {
      const input = (raw ?? {}) as {
        question?: unknown
        answer?: unknown
        date?: unknown
        grill?: unknown
        reason?: unknown
        session?: unknown
        term?: unknown
        definition?: unknown
        adr?: unknown
      }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call session_decide from the chief session, or pass session explicitly.",
        )
      }
      const grill = input.grill !== undefined ? String(input.grill).trim() : ""
      const hasDecision = input.question !== undefined || input.answer !== undefined
      if (!hasDecision && !grill) {
        throw new Error("session_decide needs a question and an answer, a grill state (confirmed or skipped), or both.")
      }
      if (grill && !isGrillMark(grill)) throw new Error('session_decide grill must be "confirmed" or "skipped".')
      const lines: string[] = []
      if (hasDecision) {
        const result = await decideSessionDoc(store, sessionID, {
          question: input.question !== undefined ? String(input.question) : undefined,
          answer: input.answer !== undefined ? String(input.answer) : undefined,
          date: input.date !== undefined ? String(input.date) : undefined,
          term: input.term !== undefined ? String(input.term) : undefined,
          definition: input.definition !== undefined ? String(input.definition) : undefined,
          adr: input.adr === true,
        }, wiki)
        lines.push(formatDecide(result))
      }
      if (grill) {
        const result = await grillSessionDoc(store, sessionID, {
          status: grill,
          reason: input.reason !== undefined ? String(input.reason) : undefined,
        })
        lines.push(formatGrill(result))
      }
      return { content: lines.join("\n") }
    },
  }
}

export type GrillResult = {
  session: string
  grill: GrillMark
  reason?: string
}

const NOTHING_TO_DECIDE = /nothing to decide/i

export function grillSessionDoc(store: Store, sessionID: string, ...rest: DocRest<typeof grillSessionDocLocked>) {
  return withDocLock(store, sessionID, () => grillSessionDocLocked(store, sessionID, ...rest))
}

async function grillSessionDocLocked(
  store: Store,
  sessionID: string,
  input: { status?: string; reason?: string },
): Promise<GrillResult> {
  const doc = await openDocForWrite(store, sessionID)
  const status = String(input.status ?? "").trim()
  if (!isGrillMark(status)) {
    throw new Error('session_decide grill must be "confirmed" or "skipped".')
  }
  const reason = oneLine(input.reason ?? "")
  if (status === "skipped" && !reason) {
    throw new Error("session_decide grill skipped requires a one-line reason.")
  }
  if (status === "confirmed" && doc.decisions.length === 0) {
    if (!reason || !NOTHING_TO_DECIDE.test(reason)) {
      throw new Error(
        "session_decide grill confirmed needs at least one ## Decisions line, unless the reason says the user confirmed there was nothing to decide.",
      )
    }
  }
  await saveSessionDoc(store, {
    ...doc,
    grill: status,
    grillReason: reason || undefined,
  })
  return { session: doc.session, grill: status, reason: reason || undefined }
}

export function formatGrill(result: GrillResult) {
  const reason = result.reason ? ` Reason: ${result.reason}.` : ""
  return `Session ${result.session} grill is ${result.grill}.${reason}`
}
