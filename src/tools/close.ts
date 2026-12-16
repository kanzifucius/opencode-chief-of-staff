import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import type { FormDef, FormMultiselectField, FormStringField } from "./forms.ts"
import { terminalStates } from "../store/history.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import { isOrphanTask, listTasks } from "../store/tasks.ts"
import { removeTaskWorktree } from "../store/worktrees.ts"
import { closeTask, type CloseInput, type CloseResult, type CloseOptions } from "../application/close.ts"
export * from "../application/close.ts"

function isWikiNote(note: string) {
  return (
    note.startsWith("folded into") ||
    note.startsWith("nothing useful") ||
    note.startsWith("orphaned record") ||
    note.startsWith("closeWikiLine is off")
  )
}

function isChecklistNote(note: string) {
  return (
    note.startsWith("checked off") ||
    note.startsWith("could not update session") ||
    note.startsWith("bound session")
  )
}

export function formatClose(result: CloseResult) {
  const parts = [
    `Closed ${result.task}.`,
    result.wikiLine ? `Wiki: ${result.wikiLine}` : undefined,
    result.deleted.length ? `Deleted: ${result.deleted.join(", ")}` : "Deleted: (nothing left on disk)",
    ...result.notes.filter((note) => !isWikiNote(note) && !isChecklistNote(note)),
    result.notes.find(isWikiNote),
    ...result.notes.filter(isChecklistNote),
  ]
  return parts.filter(Boolean).join("\n")
}

export type CloseAttempt =
  | { task: string; ok: true; result: CloseResult }
  | { task: string; ok: false; reason: string }

export function formatCloseBatch(attempts: CloseAttempt[]) {
  if (attempts.length === 1) {
    const only = attempts[0]
    return only.ok ? formatClose(only.result) : only.reason
  }
  const closed = attempts.filter((attempt) => attempt.ok).length
  const lines = attempts.map((attempt) =>
    attempt.ok ? `${attempt.task}: closed` : `${attempt.task}: refused. ${attempt.reason}`,
  )
  return [`Closed ${closed} of ${attempts.length}.`, ...lines].join("\n")
}

const taskId = { type: "string", description: renderTemplate("tools/task-id.md") } as const

function closeDescription(cfg: Pick<Config, "wikiPath" | "closeWikiLine">) {
  const wiki =
    cfg.closeWikiLine !== false
      ? renderTemplate("tools/close-wiki.md", { wikiPath: cfg.wikiPath })
      : renderTemplate("tools/close-wiki-off.md")
  return renderTemplate("tools/close.md", { wiki })
}

export function closeTool(cfg: Config, store: Store, options: CloseOptions = {}) {
  return {
    name: "task_close",
    description: closeDescription(cfg),
    input: {
      type: "object",
      properties: {
        task: taskId,
        terminal: { type: "string", enum: [...terminalStates], description: "Defaults to completed, or abandoned with force. Force cannot mark completion." },
        outcome: {
          type: "string",
          description: renderTemplate("tools/close-outcome.md"),
        },
        force: {
          type: "boolean",
          description: renderTemplate("tools/close-force.md"),
        },
        worktreeOnly: {
          type: "boolean",
          description: renderTemplate("tools/close-worktree-only.md"),
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as CloseInput & { worktreeOnly?: boolean }
      if (input.worktreeOnly === true) return { content: await removeTaskWorktree(cfg, store, input.task) }
      const result = await closeTask(cfg, store, {
        task: input.task,
        outcome: input.outcome,
        terminal: input.terminal,
        force: input.force === true,
      }, options)
      return { content: formatClose(result) }
    },
  }
}

export type CloseTaskOption = {
  id: string
  title: string
  status: string
  reason: string
}

/**
 * Real open tasks (task_close deletes the record). Orphaned records (no session,
 * worktree, PR, report or title) are left out; task_status flags them instead.
 */
export async function listCloseableTasks(store: Store): Promise<CloseTaskOption[]> {
  const tasks = await listTasks(store)
  const orphans = await Promise.all(tasks.map((task) => isOrphanTask(store, task)))
  return tasks
    .filter((_, index) => !orphans[index])
    .map((task) => ({
      id: task.task,
      title: (task.title ?? task.task).trim() || task.task,
      status: task.status,
      reason: [
        task.sessionKey ? `session ${task.sessionKey}` : undefined,
        task.worktree ? "has a worktree" : undefined,
        task.prUrl ? "has a pull request" : undefined,
        `status ${task.status}`,
      ]
        .filter(Boolean)
        .join(", "),
    }))
}

function candidateLines(tasks: CloseTaskOption[]) {
  return tasks.map((task) => `- ${task.id} (${task.title}): open because ${task.reason}. Run \`/chief-close ${task.id}\`.`)
}

const OUTCOME_FIELD: FormStringField = {
  key: "outcome",
  type: "string",
  title: "Outcome (optional)",
  description:
    "One short line for the wiki when one task is ticked. Leave blank to take a line from that task's report. When several tasks are ticked, this line is ignored and each task uses its own report.",
  default: "",
}

const FORCE_FIELD: FormStringField = {
  key: "force",
  type: "string",
  title: "Force abandon?",
  description: "Set to yes only to abandon a task that is not done. Review, findings and worktree safety still apply.",
  default: "no",
  options: [
    { value: "no", label: "No — require done", description: "Refuse unless the task status is done." },
    {
      value: "yes",
      label: "Yes — abandon",
      description: "Skip the done check. Still refuses dirty or unmerged worktrees and open review or findings.",
    },
  ],
}

function taskOptions(tasks: CloseTaskOption[]) {
  return tasks.map((task) => ({
    value: task.id,
    label: `${task.id} — ${task.title}`,
    description: `status: ${task.status}`,
  }))
}

function taskField(tasks: CloseTaskOption[]): FormMultiselectField {
  // A lone candidate is pre-ticked, so confirming the form is a plain yes.
  return {
    key: "task",
    type: "multiselect",
    title: "Tasks",
    description: "Tick every open task to close (id, title, status). Each task is closed on its own.",
    default: tasks.length === 1 ? [tasks[0].id] : [],
    options: taskOptions(tasks),
  }
}

/** Static shape kept for docs/tests; live /chief-close builds options from open tasks. */
export const CLOSE_FORM: FormDef = {
  title: "Close a chief of staff task",
  fields: [taskField([]), OUTCOME_FIELD, FORCE_FIELD],
}

export function closePickForm(tasks: CloseTaskOption[]): FormDef {
  return {
    title: "Close a chief of staff task",
    fields: [taskField(tasks), OUTCOME_FIELD, FORCE_FIELD],
  }
}

export type ClosePrompt = { task: string; outcome?: string; force: boolean }
export type CloseChoice = { tasks: string[]; outcome?: string; force: boolean } | "cancel"

function tasksFromAnswer(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : [raw]
  const seen = new Set<string>()
  const tasks: string[] = []
  for (const item of items) {
    const id = String(item ?? "").trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    tasks.push(id)
  }
  return tasks
}

export function closeOf(answer: { task?: unknown; outcome?: unknown; force?: unknown }): Exclude<CloseChoice, "cancel"> {
  const outcome = String(answer.outcome ?? "").trim() || undefined
  const forceRaw = String(answer.force ?? "no").trim().toLowerCase()
  const force = forceRaw === "yes" || forceRaw === "true" || forceRaw === "force" || forceRaw === "--force"
  // Empty selection is allowed here so the command can report clearly; closeTask still requires an id.
  return { tasks: tasksFromAnswer(answer.task), outcome, force }
}

/**
 * Parse `/chief-close <task> [outcome…] [force]` from the slash-command prompt text.
 * Returns undefined when there is no task id, so the pick list can ask.
 */
export function parseCloseArgs(text: unknown): ClosePrompt | undefined {
  const raw = String(text ?? "").trim()
  if (!raw) return undefined
  const tokens = raw.split(/\s+/).filter(Boolean)
  let force = false
  const outcomeParts: string[] = []
  let task = ""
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
    if (lower.startsWith("outcome=")) {
      const value = token.slice("outcome=".length).trim()
      if (value) outcomeParts.push(value)
      continue
    }
    if (!task && isTaskId(token)) {
      task = token
      continue
    }
    outcomeParts.push(token)
  }
  if (!task) return undefined
  return { task, outcome: outcomeParts.join(" ").trim() || undefined, force }
}

export const CLOSE_NO_TASK_MESSAGE =
  "No task id was given, so nothing was closed. Pass one as `/chief-close <task-id>` (or `/chief close <task-id>`), optionally with an outcome and `force`, or pick a task from the form."

export const CLOSE_NO_OPEN_TASKS_MESSAGE =
  "Nothing to close: no open task belongs to a session or has a worktree, pull request or report. Pass `/chief-close <task-id>` to clear a specific record."

export type CommandDelivery = "steer" | "queue"

export function closeCommand(
  store: Store | undefined,
  cfg: Config | undefined,
  say: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>,
  ask: (sessionID: string, form: FormDef) => Promise<CloseChoice>,
  note: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void> = say,
  options: CloseOptions = {},
) {
  const wikiPath = cfg?.wikiPath ?? "wiki"
  const wikiBit =
    cfg?.closeWikiLine !== false
      ? `fold Done when and a short outcome into ${wikiPath}/closed-tasks.md, `
      : "skip the wiki line (closeWikiLine is off), "
  return {
    name: "chief-close",
    description:
      `Close a finished task: ${wikiBit}remove the worktree when safe, then delete the session, reports, task record and worktree state. `
      + "Pass the task id as the argument (`/chief-close <task-id>`, also `/chief close <task-id>`); without an argument a multi-select form of open tasks asks. "
      + "Each ticked task is closed on its own. Refuses dirty or unmerged worktrees and open review or findings. A merged recorded pull request counts as landed. Retry by task id after an interruption.",
    // Forward the invocation delivery so session.synthetic is visible in the command path.
    execute: async (input: { sessionID: string; delivery?: CommandDelivery; prompt?: { text?: string } }) => {
      const { sessionID, delivery } = input
      try {
        if (!store || !cfg) {
          await say(sessionID, "No home repo was found, so nothing was closed.", delivery)
          return
        }
        const fromPrompt = parseCloseArgs(input.prompt?.text)
        if (fromPrompt) {
          try {
            await note(sessionID, `Closing ${fromPrompt.task}.`, delivery)
            const result = await closeTask(cfg, store, fromPrompt, options)
            await say(sessionID, formatClose(result), delivery)
          } catch (error) {
            await say(sessionID, error instanceof Error ? error.message : String(error), delivery)
          }
          return
        }
        await note(sessionID, "Checking for tasks to close.", delivery)
        const open = await listCloseableTasks(store)
        if (!open.length) {
          await say(sessionID, CLOSE_NO_OPEN_TASKS_MESSAGE, delivery)
          return
        }
        // Immediate reply so a missed form does not look like a silent no-op.
        await say(
          sessionID,
          "Asking which task to close… Tick one or more from the list, or cancel and run `/chief-close <task-id>` (or `/chief close <task-id>`).",
          delivery,
        )
        let choice: CloseChoice
        try {
          choice = await ask(sessionID, closePickForm(open))
        } catch (error) {
          await say(
            sessionID,
            [
              `Could not ask which task to close (${error instanceof Error ? error.message : String(error)}). Nothing was closed.`,
              "Open tasks:",
              ...candidateLines(open),
            ].join("\n"),
            delivery,
          )
          return
        }
        if (choice === "cancel") {
          await say(
            sessionID,
            "Left the task open. Confirm the form with a task id to close, or pass `/chief-close <task-id>`.",
            delivery,
          )
          return
        }
        if (!choice.tasks.length) {
          await say(sessionID, CLOSE_NO_TASK_MESSAGE, delivery)
          return
        }
        const outcome = choice.tasks.length === 1 ? choice.outcome : undefined
        const attempts: CloseAttempt[] = []
        await note(
          sessionID,
          choice.tasks.length === 1 ? `Closing ${choice.tasks[0]}.` : `Closing ${choice.tasks.length} tasks.`,
          delivery,
        )
        for (const [index, task] of choice.tasks.entries()) {
          try {
            if (choice.tasks.length > 1) await note(sessionID, `Closing ${task} (${index + 1} of ${choice.tasks.length}).`, delivery)
            const result = await closeTask(cfg, store, { task, outcome, force: choice.force }, options)
            attempts.push({ task, ok: true, result })
          } catch (error) {
            attempts.push({
              task,
              ok: false,
              reason: error instanceof Error ? error.message : String(error),
            })
          }
        }
        await say(sessionID, formatCloseBatch(attempts), delivery)
      } catch (error) {
        await say(
          sessionID,
          `chief-close failed: ${error instanceof Error ? error.message : String(error)}`,
          delivery,
        )
      }
    },
  }
}
