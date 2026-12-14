import { doneWhenRunnable, DONE_WHEN_ACCEPTED_FORMAT } from "../policy/brief.ts"
import type { Config } from "../config/resolve.ts"
import { findSessionBrief, syncSessionChecklist, type SessionBrief } from "../store/sessions.ts"
import { deriveTaskId, isTaskId, takenTaskIds, type Store } from "../store/paths.ts"
import { specGateRefusal } from "./spec.ts"
import { blockedByCycle, listTasks, loadTask, parseSeamsInput, seamsEmpty, upsertTask, type Seams } from "../store/tasks.ts"
import { ticketGateRefusal } from "./tickets.ts"

const NOTHING_TO_DECIDE = /nothing to decide/i

// When features.grill is on, a chief-session open waits for a confirmed or skipped grill.
// Confirmed also needs a decision line, unless the reason says there was nothing to decide.
function grillRefusal(brief: SessionBrief): string | undefined {
  if (brief.grill === "skipped") return undefined
  if (brief.grill !== "confirmed") {
    return `Session brief ${brief.session} is not grilled. Call brief_grill with confirmed or skipped before task_open.`
  }
  if (brief.decisions.length === 0 && !NOTHING_TO_DECIDE.test(brief.grillReason ?? "")) {
    return `Session brief ${brief.session} is marked confirmed but ## Decisions is empty. Record a decision with brief_decide, or call brief_grill again with a reason that the user confirmed there was nothing to decide.`
  }
  return undefined
}

export type OpenInput = {
  // Human title stored on the task record and shown on the board / task_status.
  title: string
  // Optional work-item or ticket key, for example ope-10 or billing. Prefixed onto the derived id.
  workItem?: string
  // Explicit id when the caller already chose one. Must pass isTaskId and must be free.
  task?: string
  // Chief OpenCode session id. When set, an open session brief is required and the task is appended.
  session?: string
  // Required Done when / AC stored on the task record (checklist is generated from the task).
  doneWhen: string
  ac: string
  // Optional task ids that must be done before this task is on the ready frontier.
  blockedBy?: unknown
  // Optional test seams. A short string is stored as written.
  seams?: Seams
  // Optional. `bug` marks a defect. Omitted keeps the feature-task path.
  kind?: string
}

function readKind(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined
  const kind = String(raw).trim()
  if (!kind) return undefined
  if (kind !== "bug") throw new Error(`task_open kind must be bug when set. Got ${kind}.`)
  return kind
}

function readBlockedBy(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined
  if (!Array.isArray(raw)) throw new Error("blockedBy must be a list of task ids.")
  const ids: string[] = []
  for (const item of raw) {
    const id = String(item).trim()
    if (!id) continue
    if (!ids.includes(id)) ids.push(id)
  }
  return ids.length ? ids : undefined
}

export type OpenResult = {
  task: string
  title: string
  created: boolean
  briefSession?: string
}

export type OpenContext = {
  sessionID?: string
}

// Opens a task with a stable readable id. When a chief session id is known, require an open
// session brief, record brief_session + Done when / AC on the task file, and regenerate the checklist.
// Without a session id, keep the legacy path (task file only; per-task briefs still work).
export async function openTask(
  store: Store,
  input: OpenInput,
  options: { grill?: boolean; spec?: boolean } = {},
): Promise<OpenResult> {
  const title = input.title.trim()
  if (!title) throw new Error("A title is required to open a task.")
  const sessionID = input.session?.trim() || ""
  let briefKey = ""
  if (sessionID) {
    const brief = await findSessionBrief(store, sessionID)
    if (!brief) {
      throw new Error(
        `No session brief for ${sessionID}. Call brief_ensure (or brief_resume) first, then task_open.`,
      )
    }
    if (brief.status === "closed") {
      throw new Error(
        `Session brief ${brief.session} is closed. Use a new chief session (or reopen the brief) before opening tasks.`,
      )
    }
    briefKey = brief.session
    if (options.grill) {
      const refusal = grillRefusal(brief)
      if (refusal) throw new Error(refusal)
    }
    if (options.spec) {
      const refusal = await specGateRefusal(store, brief)
      if (refusal) throw new Error(refusal)
    }
  }
  const taken = await takenTaskIds(store)
  let task = input.task?.trim() || ""
  if (task) {
    if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
    if (taken.has(task)) {
      const existing = await loadTask(store, task)
      if (existing) throw new Error(`${task} already exists. Reuse that id, or pick another.`)
      throw new Error(`${task} is already used under ${store.stateDir}/. Pick another id.`)
    }
  } else {
    task = deriveTaskId({ title, workItem: input.workItem, taken })
  }
  const doneWhen = input.doneWhen?.trim() || ""
  const ac = input.ac?.trim() || ""
  if (!doneWhen) {
    throw new Error(
      `task_open requires doneWhen in the accepted form: ${DONE_WHEN_ACCEPTED_FORMAT}`,
    )
  }
  if (!doneWhenRunnable(doneWhen)) {
    throw new Error(
      `doneWhen is not runnable. Use the accepted form: ${DONE_WHEN_ACCEPTED_FORMAT}`,
    )
  }
  if (!ac) {
    throw new Error(
      "task_open requires ac (acceptance criteria), for example: WHEN … the system SHALL …",
    )
  }
  const blockedBy = readBlockedBy(input.blockedBy)
  if (blockedBy) {
    const files = await listTasks(store)
    const byId = new Map(files.map((file) => [file.task, file]))
    for (const id of blockedBy) {
      if (!isTaskId(id)) throw new Error(`blockedBy names "${id}", which is not a task id.`)
      const blocker = byId.get(id)
      if (!blocker) {
        throw new Error(`blockedBy names ${id}, which has no task record. Open that task first.`)
      }
      const blockerBrief = blocker.briefSession ?? ""
      if (briefKey) {
        if (blockerBrief !== briefKey) {
          throw new Error(
            `blockedBy names ${id}, which is not on session brief ${briefKey}. A blocker must sit on the same brief.`,
          )
        }
      } else if (blockerBrief) {
        throw new Error(
          `blockedBy names ${id}, which is on session brief ${blockerBrief}. Open this task on that brief, or drop the edge.`,
        )
      }
    }
    if (blockedByCycle(task, blockedBy, files)) {
      throw new Error(`blockedBy would cycle: ${task} depends on ${blockedBy.join(", ")}.`)
    }
  }
  if (options.spec && briefKey) {
    const brief = await findSessionBrief(store, briefKey)
    if (brief) {
      const refusal = await ticketGateRefusal(store, brief, title, blockedBy)
      if (refusal) throw new Error(refusal)
    }
  }
  await upsertTask(
    store,
    task,
    {
      title,
      status: "queued",
      ...(briefKey ? { briefSession: briefKey } : {}),
      doneWhen,
      ac,
      ...(blockedBy ? { blockedBy } : {}),
      ...(input.seams && !seamsEmpty(input.seams) ? { seams: input.seams } : {}),
      ...(input.kind === "bug" ? { kind: "bug" as const } : {}),
    },
    { skipChecklistSync: true },
  )
  if (briefKey) {
    await syncSessionChecklist(store, briefKey)
  }
  return { task, title, created: true, briefSession: briefKey || undefined }
}

export function formatOpen(result: OpenResult, stateDir = ".chief") {
  if (result.briefSession) {
    return `Opened ${result.task} on session brief ${result.briefSession}. Title: ${result.title}. Checklist regenerated under ${stateDir}/sessions/${result.briefSession}.md from task records. Use this id for the worktree and every later tool. Do not rename it.`
  }
  return `Opened ${result.task}. Title: ${result.title}. Call brief_ensure for this chief session, then task_open again with the session so the checklist is regenerated — do not write ${stateDir}/briefs/${result.task}.md. Use this id for the worktree and every later tool. Do not rename it.`
}

export function openTool(store: Store, cfg?: Pick<Config, "grill" | "briefs" | "spec" | "bugLoop">) {
  const grillGate = Boolean(cfg?.grill && cfg.briefs)
  const specGate = Boolean(cfg?.spec && cfg.briefs)
  return {
    name: "task_open",
    description:
      `Open a new task and allocate a stable readable id from the title (optional workItem prefix, collision-safe). Writes ${store.stateDir}/tasks/<id>.md with the title, required doneWhen, and required ac. Optional blockedBy stores blocker task ids on the record. Optional seams sit beside Done when. Optional kind bug marks a defect.${cfg?.bugLoop ? " With features.bugLoop on, [impl/*] for a bug refuses until task_verify records fail or task_bug_loop records a Done when command." : ""} When called from a chief session that has a session brief (or with session set), sets brief_session and regenerates that brief's ## Tasks checklist from task records.${grillGate ? " With features.grill on, refuses until that brief is confirmed or skipped with brief_grill." : ""}${specGate ? " With features.spec on, a second task on that brief refuses until spec_write has written a spec with at least one seam, and until ticket_approve has accepted a draft whose title and blockedBy match this open. The first task of a session may open without a draft." : ""} Pass task to choose the id yourself. Existing opaque ids such as T-12 stay valid; this only creates new ones.`,
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short human title for the board and task_status, for example Fix invoice rounding.",
        },
        workItem: {
          type: "string",
          description: "Optional work-item or ticket key prefixed onto the id, for example ope-10 or billing.",
        },
        task: {
          type: "string",
          description: "Optional explicit task id. Must match /^[A-Za-z0-9][\\w.-]*$/ and must not already exist.",
        },
        session: {
          type: "string",
          description:
            "Optional chief OpenCode session id. Prefer omitting so the calling session is used. When set (or taken from context), an open session brief is required.",
        },
        doneWhen: {
          type: "string",
          description: `Required Done when line stored on the task record and rendered into the session checklist. Accepted form: ${DONE_WHEN_ACCEPTED_FORMAT}`,
        },
        ac: {
          type: "string",
          description:
            "Required acceptance criteria stored on the task record and rendered into the session checklist (for example: WHEN … the system SHALL …).",
        },
        blockedBy: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional task ids that must be done before this task is ready. Stored as blocked_by. Unknown ids, another session brief, and cycles are refused. Does not change status.",
        },
        seams: {
          description:
            "Optional test seams beside Done when. A short string, or a list of { name, catches, misses }. High work needs seams when features.seams is on.",
        },
        kind: {
          type: "string",
          description: "Optional. Pass bug for a defect. Omit for a feature task. Any other value is refused.",
        },
      },
      required: ["title", "doneWhen", "ac"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: OpenContext) => {
      const input = raw as Partial<OpenInput>
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const result = await openTask(store, {
        title: String(input.title ?? ""),
        workItem: input.workItem !== undefined ? String(input.workItem) : undefined,
        task: input.task !== undefined ? String(input.task) : undefined,
        session: fromInput || fromContext || undefined,
        doneWhen: input.doneWhen !== undefined ? String(input.doneWhen) : "",
        ac: input.ac !== undefined ? String(input.ac) : "",
        blockedBy: input.blockedBy,
        seams: parseSeamsInput((input as { seams?: unknown }).seams),
        kind: readKind((input as { kind?: unknown }).kind),
      }, { grill: grillGate, spec: specGate })
      return { content: formatOpen(result, store.stateDir) }
    },
  }
}

export function seamsTool(store: Store) {
  return {
    name: "task_seams",
    description:
      `Record test seams on an open task at ${store.stateDir}/tasks/<id>.md. Pass a short string, or a list of { name, catches, misses }. Use this after task_open when a high task still has no seams. Regenerates the session checklist when the task is bound.`,
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task id, for example billing-fix-invoice" },
        seams: {
          description: "A short string stored as written, or a list of { name, catches, misses }.",
        },
      },
      required: ["task", "seams"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task?: unknown; seams?: unknown }
      const task = String(input.task ?? "").trim()
      const existing = await loadTask(store, task)
      if (!existing) throw new Error(`No task record for ${task}. Call task_open first.`)
      const seams = parseSeamsInput(input.seams)
      if (!seams || seamsEmpty(seams)) throw new Error("task_seams needs at least one seam.")
      await upsertTask(store, task, { seams })
      return { content: `Recorded seams for ${task}.` }
    },
  }
}
