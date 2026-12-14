import type { FormDef, FormStringField } from "../tools/forms.ts"
import type { Store } from "./paths.ts"
import { listTasks } from "./tasks.ts"
import {
  applyHeadingLine,
  findSessionBrief,
  isSessionId,
  listSessionBriefs,
  loadSessionBrief,
  oneLine,
  saveSessionBrief,
  sessionBriefPath,
  TASKS_BEGIN,
  TASKS_END,
  type SessionBrief,
} from "./session-codec.ts"
import { syncSessionChecklist } from "./session-checklist.ts"
import { openBriefForWrite, replaceBriefBody, type BriefEnsureContext } from "./session-tools.ts"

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
