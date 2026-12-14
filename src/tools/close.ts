import { withFileLock, writeAtomic } from "../store/atomic.ts"
import { readOptional } from "../store/optional.ts"
import { archiveTask, taskGeneration, terminalStates, type TerminalState } from "../store/history.ts"
import { mkdir, rm } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import type { FormDef, FormMultiselectField, FormStringField } from "./forms.ts"
import {
  entryFromTask,
  findSessionBrief,
  listSessionBriefs,
  resolveTaskBrief,
  syncSessionChecklist,
} from "../store/sessions.ts"
import { pendingAxes, reviewComplete } from "../policy/review.ts"
import { exists, git, isTaskId, type Store } from "../store/paths.ts"
import { listTasks, loadTask, dependencyIndex, withTaskLock, type TaskFile } from "../store/tasks.ts"
import { finishVerifyRequired, reviewRequired } from "../policy/finish.ts"
import { branchLanded, unbind, type Worktree } from "../store/worktrees.ts"
import { lookupPrMerge, recordedPrLabel, type PrLookup, type PrMerge } from "./pr-state.ts"

export type CloseInput = {
  task: string
  // Short outcome folded into the wiki line. Optional; title / report can fill in.
  outcome?: string
  terminal?: TerminalState
  // Skip the status=done requirement (abandon). Review and findings gates, and worktree safety, still apply.
  force?: boolean
}

export type CloseOptions = {
  lookupPr?: PrLookup
}

export type CloseResult = {
  task: string
  wikiLine: string | undefined
  wikiFile: string | undefined
  deleted: string[]
  notes: string[]
}

const CLOSED_HEADING = "# Closed tasks"

function wikiDir(cfg: Pick<Config, "wikiPath">, home: string) {
  const rel = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  return path.join(home, rel)
}

function doneWhenOf(brief: string) {
  const match = /^Done when:[ \t]*(.+)$/im.exec(brief)
  return match?.[1]?.trim() || undefined
}

function titleOf(brief: string, task: TaskFile | undefined) {
  if (task?.title) return task.title.replace(new RegExp(`^${task.task}\\s+`), "").trim() || task.title
  const heading = /^#\s+(.+)$/m.exec(brief)?.[1]?.trim()
  if (!heading) return undefined
  return heading.replace(new RegExp(`^${task?.task ?? ""}\\s+`), "").trim() || heading
}

function outcomeOf(report: string, given: string | undefined) {
  const trimmed = given?.trim()
  if (trimmed) return trimmed
  const lines = report
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^#/.test(line) && !/^status\s*:/i.test(line))
  return lines[0] || undefined
}

// One durable line: outcome and Done when, kept in the wiki after per-task files are deleted.
export function foldLine(task: string, parts: { title?: string; outcome?: string; doneWhen?: string }) {
  const label = parts.title && parts.title !== task ? `${task} ${parts.title}` : task
  const outcome = parts.outcome?.replace(/\.+$/, "").trim() || undefined
  const body = [outcome, parts.doneWhen ? `Done when: ${parts.doneWhen}` : undefined].filter(Boolean).join(". ")
  return body ? `- ${label} — ${body}` : `- ${label}`
}

export async function foldIntoWiki(
  cfg: Pick<Config, "wikiPath">,
  store: Store,
  line: string,
  generation?: string,
): Promise<{ file: string; line: string }> {
  const dir = wikiDir(cfg, store.home)
  const file = path.join(dir, "closed-tasks.md")
  await mkdir(dir, { recursive: true })
  await withFileLock(`${file}.lock`, "wiki", async () => {
    const text = await readOptional(file) ?? ""
    const marker = generation ? ` <!-- chief:close:${generation} -->` : ""
    if (marker && text.includes(marker)) return
    const prefix = text.trimEnd().length ? (text.endsWith("\n") ? "" : "\n") : `${CLOSED_HEADING}\n\n`
    await writeAtomic(file, `${text}${prefix}${line}${marker}\n`)
  })
  return { file, line }
}

function hasRecordedPr(task: TaskFile) {
  return Boolean(task.prUrl?.trim() || task.prNumber !== undefined)
}

function unmergedRefusal(branch: string, pr: string | undefined, state: Exclude<PrMerge, { kind: "merged" }> | undefined) {
  const tail = "The task stays open until the branch is merged or dropped, then call task_close again. Close does not remove an unmerged worktree."
  if (!pr || !state) return `Branch ${branch} is not merged. ${tail}`
  switch (state.kind) {
    case "open":
      return `${pr} is still open. ${tail}`
    case "closed":
      return `${pr} was closed without being merged. ${tail}`
    case "unchecked":
      return `Could not check whether ${pr} is merged (${state.reason}). ${tail}`
    default: {
      const never: never = state
      return never
    }
  }
}

// Refuses a dirty worktree or an unmerged branch before any delete. Adopted trees are only forgotten.
// Removal goes through the same backend that created the worktree (git or Worktrunk); #47 orphan gate unchanged.
async function removeWorktreeIfSafe(
  cfg: Pick<Config, "worktreeBackend" | "worktrunkCommand">,
  store: Store,
  taskFile: TaskFile,
  id: string,
  lookupPr: PrLookup,
  archive: (commit?: string) => Promise<void>,
) {
  const record = await store.load<Worktree>("worktrees", id)
  if (!record) {
    // A lost worktrees/<id>.json must not leave a live tree behind after task files are deleted.
    const orphan = taskFile.worktree?.trim()
    if (orphan && (await exists(orphan))) {
      throw new Error(
        `${orphan} still exists but ${store.stateDir}/worktrees/${id}.json is missing. Recreate the worktree record (call task_worktree again, or remove the directory by hand), then call task_close again. Close does not leave an unrecorded worktree behind.`,
      )
    }
    await archive()
    return [] as string[]
  }
  let prLanded = false
  if (record.created) {
    if (await exists(record.path)) {
      const dirty = await git(record.path, "status", "--porcelain").catch(() => "x")
      if (dirty)
        throw new Error(
          `${record.path} has uncommitted changes. Have them committed or discarded, then call task_close again. Close does not remove a dirty worktree.`,
        )
    }
    const hasBranch = await git(record.clone, "rev-parse", "--verify", "--quiet", `refs/heads/${record.branch}`).then(
      () => true,
      () => false,
    )
    const locallyLanded = !hasBranch || (await branchLanded(record.clone, record.branch, record.base))
    if (!locallyLanded) {
      if (!hasRecordedPr(taskFile)) {
        throw new Error(unmergedRefusal(record.branch, undefined, undefined))
      }
      const origin = await git(record.clone, "remote", "get-url", "origin").catch(() => "")
      const state = await lookupPr({
        url: taskFile.prUrl,
        number: taskFile.prNumber,
        cwd: record.clone,
        origin,
      })
      if (state.kind !== "merged") {
        throw new Error(unmergedRefusal(record.branch, recordedPrLabel(taskFile.prUrl, taskFile.prNumber), state))
      }
      prLanded = true
    }
  }
  const commit = await git(record.path, "rev-parse", "HEAD").catch(() => undefined)
  await archive(commit)
  const notes = await unbind(cfg, store, id, prLanded, true)
  if (prLanded) notes.unshift(`${recordedPrLabel(taskFile.prUrl, taskFile.prNumber)} is merged, so the branch counts as landed`)
  return notes
}

function gateClose(task: TaskFile | undefined, id: string, force: boolean, reviewAxes: boolean) {
  if (!task) throw new Error(`No task record for ${id}. Nothing to close.`)
  if (!force && task.status !== "done")
    throw new Error(
      `${id} is ${task.status}, not done. Finish the work (or pass force to abandon), then call task_close. Close does not delete before the task is done.`,
    )
  if (reviewRequired(task) && !reviewComplete(task)) {
    const axes = reviewAxes ? pendingAxes(task) : []
    const send = reviewAxes
      ? axes.map((axis) => `[review/${axis}] ${id}`).join(" and ")
      : `[review] ${id}`
    throw new Error(
      `${id} profile routing requires a finished review. Send ${send}, then call task_close. Close does not delete while review is open.`,
    )
  }
  if (task.findings === "pending")
    throw new Error(
      `Findings for ${id} are still pending. Call task_findings with confirmed, not-reproduced, or none, then call task_close. Close does not delete while findings may still drive escalate or repair.`,
    )
  if (!force && finishVerifyRequired(task) && task.verify !== "pass")
    throw new Error(
      `${id} needs a passing task_verify before close. Call task_verify ${id} (it must pass), then call task_close. Close does not delete on an unverified Done when.`,
    )
}

async function deleteArtefacts(store: Store, task: string) {
  const deleted: string[] = []
  for (const [kind, name] of [
    ["briefs", `${task}.md`],
    ["reports", `${task}.md`],
    ["reports", `${task}-standards.md`],
    ["reports", `${task}-spec.md`],
    ["reports", `${task}-pr.md`],
    ["worktrees", `${task}.json`],
    ["tasks", `${task}.md`],
  ] as const) {
    const file = store.file(kind, name)
    if (await exists(file)) {
      await rm(file, { force: true })
      deleted.push(`${store.stateDir}/${kind}/${name}`)
    }
  }
  return deleted
}

function softCheckOffMiss(message: string) {
  return /No session brief for /.test(message)
}

// Regenerate checklists with this task closed (ledger entry); leave the session brief until brief_close.
// Bound brief_session first; then sweep every brief that still lists this task as open.
// Never delete task artefacts while an open checklist entry remains (brief_close would stick).
async function checkOffOpenChecklistEntries(store: Store, task: TaskFile, id: string, notes: string[]) {
  const closing = { ...entryFromTask(task, false), status: "done" as const }
  const checked = new Set<string>()
  if (task.briefSession) {
    try {
      const brief = await findSessionBrief(store, task.briefSession)
      if (!brief) {
        notes.push(
          `bound session brief ${task.briefSession} was skipped (No session brief for ${task.briefSession}.)`,
        )
      } else {
        await syncSessionChecklist(store, brief.session, { closing })
        checked.add(brief.session)
        notes.push(
          `checked off ${id} on session brief ${brief.session} (session brief kept until brief_close)`,
        )
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!softCheckOffMiss(message)) throw error
      notes.push(`bound session brief ${task.briefSession} was skipped (${message})`)
    }
  }

  for (const brief of await listSessionBriefs(store)) {
    if (checked.has(brief.session)) continue
    if (!brief.tasks.some((entry) => entry.id === id && entry.open)) continue
    await syncSessionChecklist(store, brief.session, { closing })
    checked.add(brief.session)
    notes.push(`checked off ${id} on session brief ${brief.session} (session brief kept until brief_close)`)
  }

  for (const brief of await listSessionBriefs(store)) {
    const open = brief.tasks.find((entry) => entry.id === id && entry.open)
    if (open) {
      throw new Error(
        `Session brief ${brief.session} still has open checklist task ${id}. Close could not check it off; refusing to delete task state.`,
      )
    }
  }
}

type Closure = {
  binding?: Worktree
  key: string
  terminal: TerminalState
  force: boolean
  outcome?: string
  commit?: string
  wikiPath: string
  stage: "validated" | "archive" | "worktree" | "wiki" | "checklist" | "cleanup"
  result: CloseResult
}

export async function closeTask(
  cfg: Pick<Config, "wikiPath" | "closeWikiLine" | "worktreeBackend" | "worktrunkCommand" | "reviewAxes" | "seams" | "frontier">,
  store: Store,
  input: CloseInput,
  options: CloseOptions = {},
): Promise<CloseResult> {
  if (!isTaskId(input.task)) throw new Error(`"${input.task}" is not a task id.`)
  return withTaskLock(store, input.task, () => closeLocked(cfg, store, input, options))
}

async function closeLocked(cfg: Parameters<typeof closeTask>[0], store: Store, input: CloseInput, options: CloseOptions) {
  const task = await loadTask(store, input.task)
  const id = input.task
  const generation = task && await taskGeneration(store, id)
  let journal = await store.load<Closure>("closures", id)
  if (generation && journal?.key !== generation.key) journal = undefined
  // The active file is always deleted last. Never repeat cleanup against a reused ID.
  if (!task && journal && (journal.stage === "checklist" || journal.stage === "cleanup")) {
    if (journal.stage !== "cleanup") await store.save("closures", id, { ...journal, stage: "cleanup" })
    return journal.result
  }
  if (journal) input = { task: id, force: journal.force, terminal: journal.terminal, outcome: journal.outcome }
  gateClose(task, id, Boolean(input.force), Boolean(cfg.reviewAxes))
  if (journal?.stage !== "checklist" && !input.force && cfg.seams && task?.complexity?.level === "high") {
    const report = await readOptional(store.file("reports", `${input.task}.md`)) ?? ""
    if (!/^Red:\s*\S/m.test(report)) {
      throw new Error(
        `${input.task} is rated high and the report has no Red: line. Write the failing test command as Red: in ${store.stateDir}/reports/${input.task}.md, then call task_close. Pass force to abandon.`,
      )
    }
  }

  const terminal = input.terminal ?? (input.force ? "abandoned" : "completed")
  if (!terminalStates.includes(terminal) || (input.force && terminal === "completed"))
    throw new Error("Use completed without force, or cancelled, abandoned or superseded.")
  const result: CloseResult = journal?.result ?? { task: id, notes: [], deleted: [], wikiFile: undefined, wikiLine: undefined }
  const { notes } = result
  const state: Closure = journal ?? {
    binding: await store.load<Worktree>("worktrees", id),
    key: generation!.key, terminal, force: Boolean(input.force), outcome: input.outcome,
    wikiPath: cfg.wikiPath, stage: "validated", result,
  }
  async function checkpoint(stage: Closure["stage"]) {
    state.stage = stage
    await store.save("closures", id, state)
  }
  if (state.stage === "validated" || state.stage === "archive") {
    if (journal && JSON.stringify(await store.load("worktrees", id)) !== JSON.stringify(state.binding))
      throw new Error(`Worktree binding changed during close for ${id}. Check the worktree before retrying.`)
    const removed = await removeWorktreeIfSafe(cfg, store, task!, id, options.lookupPr ?? lookupPrMerge, async commit => {
      if (!journal) {
        state.commit = commit
        if (cfg.closeWikiLine !== false) {
          const resolved = await resolveTaskBrief(store, id, task?.briefSession)
          const brief = resolved?.text ?? (await readOptional(store.file("briefs", `${id}.md`)) ?? "")
          const report = await readOptional(store.file("reports", `${id}.md`)) ?? ""
          const doneWhen = doneWhenOf(brief)
          const outcome = outcomeOf(report, input.outcome)
          const title = titleOf(brief, task)
          if (doneWhen || outcome || title) result.wikiLine = foldLine(id, { title, outcome, doneWhen })
          else notes.push("nothing useful to fold into the wiki")
        } else notes.push("closeWikiLine is off; skipped the wiki line")
        await checkpoint("validated")
      }
      if (state.stage === "validated") {
        await archiveTask(store, task!, terminal, state.outcome, state.commit)
        await checkpoint("archive")
      }
    })
    notes.push(...removed)
    await checkpoint("worktree")
  }
  if (state.stage === "worktree") {
    if (result.wikiLine) {
      const folded = await foldIntoWiki(state, store, result.wikiLine, state.key)
      result.wikiFile = folded.file
      notes.push(`folded into ${path.relative(store.home, folded.file).split(path.sep).join("/")}`)
    }
    await checkpoint("wiki")
  }
  if (state.stage === "wiki") {
    await checkOffOpenChecklistEntries(store, task!, id, notes)
    await checkpoint("checklist")
  }
  const current = await store.load<Worktree>("worktrees", id)
  if (current && JSON.stringify(current) !== JSON.stringify(state.binding))
    throw new Error(`Worktree binding changed during close for ${id}. Check the worktree before retrying.`)
  const tree = state.binding?.path ?? task?.worktree
  if (tree && state.binding?.created !== false && await exists(tree))
    throw new Error(`${tree} still exists. Check the worktree before retrying task_close.`)
  result.deleted = await deleteArtefacts(store, id)
  if (cfg.frontier && terminal === "completed") {
    const remaining = await listTasks(store)
    const deps = await dependencyIndex(store, remaining)
    const ready = remaining
      .filter((file) => file.status !== "done" && file.briefSession === task?.briefSession &&
        file.blockedBy?.includes(input.task) && deps.ready(file))
      .map((file) => file.task)
    if (ready.length) notes.push(`Ready now: ${ready.join(", ")}. Do not start them until you send the next step.`)
  }
  notes.push(
    "Reopen needs a new task id (or a fresh brief and worktree). Closed state is not resurrected.",
  )
  await checkpoint("cleanup")
  return result
}

function isWikiNote(note: string) {
  return (
    note.startsWith("folded into") ||
    note.startsWith("nothing useful") ||
    note.startsWith("closeWikiLine is off")
  )
}

function isChecklistNote(note: string) {
  return (
    note.startsWith("checked off") ||
    note.startsWith("could not update session") ||
    note.startsWith("bound session brief")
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

function closeDescription(cfg: Pick<Config, "wikiPath" | "closeWikiLine" | "seams">) {
  const wiki =
    cfg.closeWikiLine !== false
      ? renderTemplate("tools/close-wiki.md", { wikiPath: cfg.wikiPath })
      : renderTemplate("tools/close-wiki-off.md")
  const red = cfg.seams ? renderTemplate("tools/close-seams.md") : ""
  return renderTemplate("tools/close.md", { wiki, red })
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
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as CloseInput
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
}

/** Tasks still on disk (task_close deletes the record). Shown in the /chief-close pick list. */
export async function listCloseableTasks(store: Store): Promise<CloseTaskOption[]> {
  const tasks = await listTasks(store)
  return tasks.map((task) => ({
    id: task.task,
    title: (task.title ?? task.task).trim() || task.task,
    status: task.status,
  }))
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
  return {
    key: "task",
    type: "multiselect",
    title: "Tasks",
    description: "Tick every open task to close (id, title, status). Each task is closed on its own.",
    default: [],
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
  "No open tasks to close. Open one with `task_open`, or pass `/chief-close <task-id>` when a task record exists."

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
      `Close a finished task: ${wikiBit}remove the worktree when safe, then delete the brief, reports, task record and worktree state. `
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
            `Could not ask which task to close (${error instanceof Error ? error.message : String(error)}). Pass a task id as /chief-close <task-id>.`,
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
