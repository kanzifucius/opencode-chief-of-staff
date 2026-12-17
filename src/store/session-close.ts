import { mkdir, rename, rm } from "node:fs/promises"
import type { FormDef, FormStringField } from "../tools/forms.ts"
import type { Store } from "./paths.ts"
import { renderTemplate } from "../templates.ts"
import { specFile } from "./layout.ts"
import { exists } from "./paths.ts"
import { resolveSession } from "../commands/resolve.ts"
import {
  findSessionDoc,
  isSessionId,
  listSessionDocs,
  oneLine,
  saveSessionDoc,
  TASKS_BEGIN,
  TASKS_END,
  withDocLock,
  type DocRest,
} from "./session-codec.ts"
import { openDocForWrite, replaceDocBody, type DocEnsureContext } from "./session-tools.ts"
import { listFriction, retroCandidates } from "./friction.ts"
import { carryDocIntoWiki, type DocWiki, type WikiCarry } from "./session-wiki.ts"

export type CloseSessionResult = {
  session: string
  path: string
  /** True when this call wrote status: closed. False when the doc was already closed. */
  archived: boolean
  alreadyClosed: boolean
  openTasks: string[]
  retroSkipped?: boolean
  wiki?: WikiCarry
  /** Gate refusals and tool failures recorded on the session: candidates for the retro line. */
  retroCandidates?: string[]
}

async function frictionOf(store: Store, doc: { session: string; slug?: string; sessions: string[] }) {
  return retroCandidates(await listFriction(store, [doc.session, ...(doc.slug ? [doc.slug] : []), ...doc.sessions]))
}

const RETRO_LINE = /^Retro:\s+\S.*$/m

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

// Move a closed session's whole folder to archive/<key>/, with the files of any task still in it
// (a force close leaves open tasks). Returns the session path after the move.
async function archiveDocFolder(store: Store, key: string) {
  const from = store.file("sessions", key)
  const to = store.file("archive", key)
  if (!(await exists(from))) return specFile(store, `archive/${key}`)
  await mkdir(store.file("archive"), { recursive: true })
  // A second close can recreate sessions/<key>/ for a leftover file. The archived session stays the copy that is kept.
  if (await exists(to) && (await exists(specFile(store, `archive/${key}`))) && !(await exists(specFile(store, `sessions/${key}`)))) {
    await rm(from, { recursive: true, force: true })
    return specFile(store, `archive/${key}`)
  }
  if (await exists(to)) throw new Error(`${store.stateDir}/archive/${key} already exists. Move or remove it by hand, then close again.`)
  await rename(from, to)
  return specFile(store, `archive/${key}`)
}

// Explicit session close only — never auto-fold when the last task closes.
// Marks status closed, keeps the session and moves the folder to archive/<key>/.
// `sessionID` may be a file key, slug, or attached OpenCode session id.
export function closeSession(store: Store, sessionID: string, ...rest: DocRest<typeof closeSessionLocked>) {
  return withDocLock(store, sessionID, () => closeSessionLocked(store, sessionID, ...rest))
}

async function closeSessionLocked(
  store: Store,
  sessionID: string,
  input: { force?: boolean; retro?: boolean; wiki?: DocWiki } = {},
): Promise<CloseSessionResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const doc = await findSessionDoc(store, sessionID)
  if (!doc) throw new Error(`No session for ${sessionID}.`)
  if (doc.status === "closed") {
    const wiki = input.wiki ? await carryDocIntoWiki(store, input.wiki, doc) : undefined
    // A doc closed by an older run may still sit in sessions/; finish the move.
    const moved = await archiveDocFolder(store, doc.session)
    return {
      session: doc.session,
      path: moved,
      archived: false,
      alreadyClosed: true,
      openTasks: [],
      wiki,
    }
  }
  const openTasks = doc.tasks.filter((task) => task.open).map((task) => task.id)
  if (openTasks.length && !input.force) {
    throw new Error(
      `Session ${doc.session} still has open checklist tasks (${openTasks.join(", ")}). Close those with task_close first, or pass force to archive anyway.`,
    )
  }
  const retroMissing = Boolean(input.retro) && !doc.retro
  const candidates = await frictionOf(store, doc)
  if (retroMissing && !input.force) {
    throw new Error(
      `Session ${doc.session} has no retro. Call session_close again with retro (one environment change) or retroNone (a reason). Pass force to archive without a retro.${candidates.length ? ` Retro candidates from this session: ${candidates.map((line) => `- ${line}`).join(" ")}` : ""}`,
    )
  }
  const wiki = input.wiki ? await carryDocIntoWiki(store, input.wiki, doc) : undefined
  const closed = await saveSessionDoc(store, { ...doc, status: "closed" })
  const moved = await archiveDocFolder(store, doc.session)
  return {
    session: closed.session,
    path: moved,
    archived: true,
    alreadyClosed: false,
    openTasks,
    retroSkipped: retroMissing || undefined,
    wiki,
    ...(candidates.length ? { retroCandidates: candidates } : {}),
  }
}

export function formatDocClose(result: CloseSessionResult, stateDir = ".chief") {
  const rel = result.path.includes("/archive/")
    ? `${stateDir}/archive/${result.session}/spec.md`
    : `${stateDir}/sessions/${result.session}/spec.md`
  if (result.alreadyClosed) {
    return `Session ${result.session} is already closed at ${rel} (kept on disk). session_start with resume will not offer it as open.`
  }
  const forced =
    result.openTasks.length > 0
      ? ` Forced with open tasks still listed: ${result.openTasks.join(", ")}.`
      : ""
  const skipped = result.retroSkipped ? " Retro skipped." : ""
  const friction = result.retroCandidates?.length
    ? `\nRetro candidates (gate refusals and tool failures recorded on this session):\n${result.retroCandidates.map((line) => `- ${line}`).join("\n")}`
    : ""
  const wiki = result.wiki?.files.length
    ? ` Wiki: ${result.wiki.files.join(", ")}.`
    : ""
  return `Archived session ${result.session} at ${rel} (kept on disk; status closed).${forced}${skipped}${wiki} session_start with resume will not offer it as open. Session close is explicit; task_close alone never archives the session.${friction}`
}

export function sessionCloseTool(store: Store, retro = false, wiki?: DocWiki) {
  return {
    name: "session_close",
    description: renderTemplate(retro ? "tools/session-close-retro.md" : "tools/session-close.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: renderTemplate("tools/session-close-session.md"),
        },
        force: {
          type: "boolean",
          description: renderTemplate(retro ? "tools/session-close-force-retro.md" : "tools/session-close-force.md"),
        },
        retro: {
          type: "string",
          description: renderTemplate("tools/session-close-retro-proposal.md"),
        },
        retroNone: {
          type: "string",
          description: renderTemplate("tools/session-close-retro-none.md"),
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: DocEnsureContext) => {
      const input = (raw ?? {}) as { session?: unknown; force?: unknown; retro?: unknown; retroNone?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call session_close from the chief session, or pass session explicitly.",
        )
      }
      const proposal = input.retro !== undefined ? String(input.retro) : undefined
      const none = input.retroNone !== undefined ? String(input.retroNone) : undefined
      if (proposal !== undefined && none !== undefined) {
        throw new Error("Pass retro (one proposal) or retroNone (a reason), not both.")
      }
      if (proposal !== undefined || none !== undefined) {
        await recordSessionRetro(store, sessionID, { proposal, none: none !== undefined, reason: none })
      }
      const result = await closeSession(store, sessionID, { force: input.force === true, retro, wiki })
      return { content: formatDocClose(result, store.stateDir) }
    },
  }
}

export type RetroResult = {
  session: string
  line: string
}

export function recordSessionRetro(store: Store, sessionID: string, ...rest: DocRest<typeof recordSessionRetroLocked>) {
  return withDocLock(store, sessionID, () => recordSessionRetroLocked(store, sessionID, ...rest))
}

async function recordSessionRetroLocked(
  store: Store,
  sessionID: string,
  input: { proposal?: string; none?: boolean; reason?: string },
): Promise<RetroResult> {
  const doc = await openDocForWrite(store, sessionID)
  const proposal = oneLine(input.proposal ?? "")
  const reason = oneLine(input.reason ?? "")
  if (input.none) {
    if (!reason) throw new Error("session_close retroNone requires a one-line reason.")
    if (proposal) throw new Error("session_close retroNone does not take a proposal.")
  } else if (!proposal) {
    throw new Error("session_close retro needs one proposal, or retroNone with a reason.")
  }
  const line = input.none ? `Retro: none. ${reason}` : `Retro: ${proposal}`
  const body = applyRetroLine(doc.body, line)
  await replaceDocBody(store, doc.session, body)
  await saveSessionDoc(store, { ...doc, body, retro: line })
  return { session: doc.session, line }
}

export type CloseSessionOption = {
  key: string
  slug?: string
  title: string
  openTaskCount: number
}

/** Open sessions for the /chief close-session pick list. */
export async function listCloseableDocs(store: Store): Promise<CloseSessionOption[]> {
  const docs = await listSessionDocs(store)
  return docs
    .filter((doc) => doc.status === "open")
    .sort((a, b) => {
      if (a.updated < b.updated) return 1
      if (a.updated > b.updated) return -1
      return b.session.localeCompare(a.session)
    })
    .map((doc) => ({
      key: doc.session,
      slug: doc.slug,
      title: doc.title,
      openTaskCount: doc.tasks.filter((task) => task.open).length,
    }))
}

const DOC_FORCE_FIELD: FormStringField = {
  key: "force",
  type: "string",
  title: "Force archive?",
  description: "Set to yes only when open checklist tasks remain and you still want to archive the session.",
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

export const CLOSE_SESSION_FORM: FormDef = {
  title: "Archive a session",
  fields: [
    {
      key: "doc",
      type: "string",
      title: "Session",
      description: "Pick an open session to archive (slug, title, open task count).",
      default: "",
    },
    DOC_FORCE_FIELD,
  ],
}

export function closeSessionPickForm(docs: CloseSessionOption[]): FormDef {
  const options = docs.map((doc) => {
    const slug = doc.slug ?? doc.key
    const openBit =
      doc.openTaskCount === 1 ? "1 open task" : `${doc.openTaskCount} open tasks`
    return {
      value: doc.key,
      label: `${slug} — ${doc.title}`,
      description: openBit,
    }
  })
  return {
    title: "Archive a session",
    fields: [
      {
        key: "doc",
        type: "string",
        title: "Session",
        description: "Pick an open session to archive (slug, title, open task count).",
        default: options[0]?.value ?? "",
        options,
      },
      DOC_FORCE_FIELD,
    ],
  }
}

export type CloseSessionChoice = { doc: string; force: boolean } | "cancel"

export function closeSessionOf(answer: { doc?: unknown; force?: unknown }): Exclude<CloseSessionChoice, "cancel"> {
  const doc = String(answer.doc ?? "").trim()
  const forceRaw = String(answer.force ?? "no").trim().toLowerCase()
  const force = forceRaw === "yes" || forceRaw === "true" || forceRaw === "force" || forceRaw === "--force"
  return { doc, force }
}

/**
 * Parse `/chief close-session <slug|session> [force]` from the slash-command prompt text.
 * Returns undefined when there is no doc ref, so the pick list can ask.
 */
export function parseCloseSessionArgs(text: unknown): Exclude<CloseSessionChoice, "cancel"> | undefined {
  const raw = String(text ?? "").trim()
  if (!raw) return undefined
  const tokens = raw.split(/\s+/).filter(Boolean)
  let force = false
  let doc = ""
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
    if (!doc && isSessionId(token)) {
      doc = token
      continue
    }
  }
  if (!doc) return undefined
  return { doc, force }
}

export const CLOSE_SESSION_NO_REF_MESSAGE =
  "No session was given, so nothing was archived. Pass one as `/chief close-session <slug>`, optionally with `force`, or pick a session from the form."

export const CLOSE_SESSION_NO_OPEN_MESSAGE =
  "No open sessions to archive. Create one with `session_start`, or pass `/chief close-session <slug>` for a session that still exists."

export type CommandDelivery = "steer" | "queue"

export function closeSessionCommand(
  store: Store | undefined,
  say: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>,
  ask: (sessionID: string, form: FormDef) => Promise<CloseSessionChoice>,
  retro = false,
  note: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void> = say,
  wiki?: DocWiki,
) {
  return {
    name: "chief-close-session",
    description:
      "Archive a session: mark status closed and keep the file on disk (never delete). "
      + "Pass the slug or session key (`/chief close-session <slug>`); without an argument a pick list of open sessions asks. "
      + "Refuses while checklist tasks are still open unless force. "
      + (retro ? "When close.retro is on, also refuses until a Retro: line is recorded (retro or retroNone). force archives and reports that the retro was skipped. " : "")
      + "session_start resume no longer offers a closed session. Settled decisions, ## Terms and closed tasks are copied into the wiki, dated, and a code claim cites the commit it was true at. The transcript is not copied.",
    // `args` comes from the /chief dispatcher, already validated and resolved.
    execute: async (input: { sessionID: string; delivery?: CommandDelivery; prompt?: { text?: string }; args?: { doc: string; force: boolean } }) => {
      const { sessionID, delivery } = input
      try {
        if (!store) {
          await say(sessionID, "No home repo was found, so nothing was archived.", delivery)
          return
        }
        let fromPrompt = input.args ?? parseCloseSessionArgs(input.prompt?.text)
        if (fromPrompt && !input.args) {
          const found = await resolveSession(store, fromPrompt.doc)
          if (!found.ok) {
            await say(sessionID, `${found.message}\nUsage: /chief close-session <session> [force]\nNothing was archived.`, delivery)
            return
          }
          fromPrompt = { ...fromPrompt, doc: found.id }
        }
        let choice: CloseSessionChoice
        if (fromPrompt) {
          choice = fromPrompt
        } else {
          await note(sessionID, "Checking for sessions to archive.", delivery)
          const open = await listCloseableDocs(store)
          if (!open.length) {
            await say(sessionID, CLOSE_SESSION_NO_OPEN_MESSAGE, delivery)
            return
          }
          await say(
            sessionID,
            "Asking which session to archive… Pick one from the list, or cancel and run `/chief close-session <slug>`.",
            delivery,
          )
          try {
            choice = await ask(sessionID, closeSessionPickForm(open))
          } catch (error) {
            await say(
              sessionID,
              `Could not ask which session to archive (${error instanceof Error ? error.message : String(error)}). Pass a slug as /chief close-session <slug>.`,
              delivery,
            )
            return
          }
        }
        if (choice === "cancel") {
          await say(
            sessionID,
            "Left the session open. Confirm the form to archive, or pass `/chief close-session <slug>`.",
            delivery,
          )
          return
        }
        if (!choice.doc.trim()) {
          await say(sessionID, CLOSE_SESSION_NO_REF_MESSAGE, delivery)
          return
        }
        try {
          await note(sessionID, `Archiving session ${choice.doc}.`, delivery)
          const result = await closeSession(store, choice.doc, { force: choice.force, retro, wiki })
          await say(sessionID, formatDocClose(result, store.stateDir), delivery)
        } catch (error) {
          await say(sessionID, error instanceof Error ? error.message : String(error), delivery)
        }
      } catch (error) {
        await say(
          sessionID,
          `chief-close-session failed: ${error instanceof Error ? error.message : String(error)}`,
          delivery,
        )
      }
    },
  }
}
