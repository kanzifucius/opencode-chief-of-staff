import { mkdir, rename, rm } from "node:fs/promises"
import type { FormDef, FormStringField } from "../tools/forms.ts"
import type { Store } from "./paths.ts"
import { renderTemplate } from "../templates.ts"
import { listTasks } from "./tasks.ts"
import { briefFile, listIndex, writeIndex } from "./layout.ts"
import { exists } from "./paths.ts"
import {
  applyHeadingLine,
  findSessionBrief,
  isSessionId,
  listSessionBriefs,
  loadSessionBrief,
  oneLine,
  saveSessionBrief,
  sessionBriefFile,
  TASKS_BEGIN,
  TASKS_END,
  type SessionBrief,
  withBriefLock,
  type BriefRest,
} from "./session-codec.ts"
import { syncSessionChecklist } from "./session-checklist.ts"
import { openBriefForWrite, replaceBriefBody, type BriefEnsureContext } from "./session-tools.ts"
import { carryBriefIntoWiki, type BriefWiki, type WikiCarry } from "./session-wiki.ts"

export type CloseBriefResult = {
  session: string
  path: string
  /** True when this call wrote status: closed. False when the brief was already closed. */
  archived: boolean
  alreadyClosed: boolean
  openTasks: string[]
  retroSkipped?: boolean
  wiki?: WikiCarry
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

// Checklist sync copies `<key>.md` to `<key>.md.bak` before it rewrites a legacy unmarked
// `## Tasks` section. The bak stays while the brief is open so that unmarked text can be
// restored. Once the brief is archived, that recovery copy is no longer needed.
async function removeChecklistBackup(briefPath: string) {
  await rm(`${briefPath}.bak`, { force: true })
}

// Move a closed brief's whole folder to archive/<key>/ and point the index entries of any task still
// in it (a force close leaves open tasks) at the new folder. Returns the brief path after the move.
async function archiveBriefFolder(store: Store, key: string) {
  const from = store.file("sessions", key)
  const to = store.file("archive", key)
  if (!(await exists(from))) return briefFile(store, `archive/${key}`)
  await mkdir(store.file("archive"), { recursive: true })
  // A second close can recreate sessions/<key>/ for a leftover bak. The archived brief stays the copy that is kept.
  if (await exists(to) && (await exists(briefFile(store, `archive/${key}`))) && !(await exists(briefFile(store, `sessions/${key}`)))) {
    await rm(from, { recursive: true, force: true })
    return briefFile(store, `archive/${key}`)
  }
  if (await exists(to)) throw new Error(`${store.stateDir}/archive/${key} already exists. Move or remove it by hand, then close again.`)
  await rename(from, to)
  for (const [id, folder] of await listIndex(store)) {
    if (folder === `sessions/${key}`) await writeIndex(store, id, `archive/${key}`)
  }
  return briefFile(store, `archive/${key}`)
}

// Explicit session close only — never auto-fold when the last task closes.
// Marks status closed, keeps the brief, removes the checklist migration bak, and moves the folder to archive/<key>/.
// `sessionID` may be a file key, slug, or attached OpenCode session id.
export function closeSessionBrief(store: Store, sessionID: string, ...rest: BriefRest<typeof closeSessionBriefLocked>) {
  return withBriefLock(store, sessionID, () => closeSessionBriefLocked(store, sessionID, ...rest))
}

async function closeSessionBriefLocked(
  store: Store,
  sessionID: string,
  input: { force?: boolean; retro?: boolean; wiki?: BriefWiki } = {},
): Promise<CloseBriefResult> {
  if (!isSessionId(sessionID)) throw new Error(`"${sessionID}" is not a usable OpenCode session id.`)
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) throw new Error(`No session brief for ${sessionID}.`)
  const path = await sessionBriefFile(store, brief.session)
  if (brief.status === "closed") {
    const wiki = input.wiki ? await carryBriefIntoWiki(store, input.wiki, brief) : undefined
    await removeChecklistBackup(path)
    // A brief closed by an older run may still sit in sessions/; finish the move.
    const moved = await archiveBriefFolder(store, brief.session)
    return {
      session: brief.session,
      path: moved,
      archived: false,
      alreadyClosed: true,
      openTasks: [],
      wiki,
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
  const wiki = input.wiki ? await carryBriefIntoWiki(store, input.wiki, brief) : undefined
  const closed = await saveSessionBrief(store, { ...brief, status: "closed" })
  await removeChecklistBackup(path)
  const moved = await archiveBriefFolder(store, brief.session)
  return {
    session: closed.session,
    path: moved,
    archived: true,
    alreadyClosed: false,
    openTasks,
    retroSkipped: retroMissing || undefined,
    wiki,
  }
}

export function formatBriefClose(result: CloseBriefResult, stateDir = ".chief") {
  const rel = result.path.includes("/archive/")
    ? `${stateDir}/archive/${result.session}/brief.md`
    : `${stateDir}/sessions/${result.session}/brief.md`
  if (result.alreadyClosed) {
    return `Session brief ${result.session} is already closed at ${rel} (kept on disk). brief_resume will not offer it as open.`
  }
  const forced =
    result.openTasks.length > 0
      ? ` Forced with open tasks still listed: ${result.openTasks.join(", ")}.`
      : ""
  const skipped = result.retroSkipped ? " Retro skipped." : ""
  const wiki = result.wiki?.files.length
    ? ` Wiki: ${result.wiki.files.join(", ")}.`
    : ""
  return `Archived session brief ${result.session} at ${rel} (kept on disk; status closed).${forced}${skipped}${wiki} brief_resume will not offer it as open. Session close is explicit; task_close alone never archives the session brief.`
}

export function briefCloseTool(store: Store, retro = false, wiki?: BriefWiki) {
  return {
    name: "brief_close",
    description: renderTemplate(retro ? "tools/brief-close-retro.md" : "tools/brief-close.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: renderTemplate("tools/brief-close-session.md"),
        },
        force: {
          type: "boolean",
          description: renderTemplate(retro ? "tools/brief-close-force-retro.md" : "tools/brief-close-force.md"),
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
      const result = await closeSessionBrief(store, sessionID, { force: input.force === true, retro, wiki })
      return { content: formatBriefClose(result, store.stateDir) }
    },
  }
}

export type RetroResult = {
  session: string
  line: string
}

export function recordSessionRetro(store: Store, sessionID: string, ...rest: BriefRest<typeof recordSessionRetroLocked>) {
  return withBriefLock(store, sessionID, () => recordSessionRetroLocked(store, sessionID, ...rest))
}

async function recordSessionRetroLocked(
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
    description: renderTemplate("tools/brief-retro.md"),
    input: {
      type: "object",
      properties: {
        proposal: {
          type: "string",
          description: renderTemplate("tools/brief-retro-proposal.md"),
        },
        none: {
          type: "boolean",
          description: renderTemplate("tools/brief-retro-none.md"),
        },
        reason: {
          type: "string",
          description: renderTemplate("tools/brief-retro-reason.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/brief-close-session.md"),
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
  note: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void> = say,
  wiki?: BriefWiki,
) {
  return {
    name: "chief-close-brief",
    description:
      "Archive a session brief: mark status closed and keep the file on disk (never delete). Removes the checklist migration .bak if one exists. "
      + "Pass the slug or session key (`/chief-close-brief <slug>`, also `/chief close-brief <slug>`); without an argument a pick list of open briefs asks. "
      + "Refuses while checklist tasks are still open unless force. "
      + (retro ? "When close.retro is on, also refuses until brief_retro has written a Retro: line. force archives and reports that the retro was skipped. " : "")
      + "brief_resume no longer offers a closed brief. Settled decisions and ## Terms are copied into the wiki, dated, and a code claim cites the commit it was true at. The transcript is not copied.",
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
          await note(sessionID, "Checking for session briefs to archive.", delivery)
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
          await note(sessionID, `Archiving session brief ${choice.brief}.`, delivery)
          const result = await closeSessionBrief(store, choice.brief, { force: choice.force, retro, wiki })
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
