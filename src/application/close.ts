import { completionBlock } from "../policy/completion.ts"
import { withFileLock, writeAtomic } from "../store/atomic.ts"
import { readOptional } from "../store/optional.ts"
import { transition } from "../policy/workflow.ts"
import { archiveTask, listTaskHistory, taskGeneration, type TerminalState } from "../store/history.ts"
import { mkdir, rm } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import {
  entryFromTask,
  findSessionBrief,
  listSessionBriefs,
  resolveTaskBrief,
  syncSessionChecklist,
} from "../store/sessions.ts"
import { escapeRegExp, exists, git, isTaskId, type Store } from "../store/paths.ts"
import { listTasks, loadTask, dependencyIndex, withTaskLock, type TaskFile } from "../store/tasks.ts"
import { branchLanded, loadWorktree, unbind, type Worktree } from "../store/worktrees.ts"
import { legacyBriefPath, readIndex, removeIndex, reportPath, taskPath, worktreePath } from "../store/layout.ts"
import { lookupPrMerge, recordedPrLabel, type PrLookup, type PrMerge } from "../tools/pr-state.ts"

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
  if (task?.title) return task.title.replace(new RegExp(`^${escapeRegExp(task.task)}\\s+`), "").trim() || task.title
  const heading = /^#\s+(.+)$/m.exec(brief)?.[1]?.trim()
  if (!heading) return undefined
  return heading.replace(new RegExp(`^${escapeRegExp(task?.task ?? "")}\\s+`), "").trim() || heading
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
  archive?: (commit?: string) => Promise<void>,
) {
  const record = await loadWorktree(store, id)
  if (!record) {
    // A lost worktree record must not leave a live tree behind after task files are deleted.
    const orphan = taskFile.worktree?.trim()
    if (orphan && (await exists(orphan))) {
      throw new Error(
        `${orphan} still exists but its worktree record is missing from the task folder. Recreate the worktree record (call task_worktree again, or remove the directory by hand), then call task_close again. Close does not leave an unrecorded worktree behind.`,
      )
    }
    await archive?.()
    return [] as string[]
  }
  let prLanded = false
  if (record.created) {
    if (await exists(record.path)) {
      const dirty = await git(record.path, "--no-optional-locks", "status", "--porcelain").catch(() => "x")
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
  if (!archive) return []
  const commit = await git(record.path, "rev-parse", "HEAD").catch(() => undefined)
  await archive(commit)
  const notes = await unbind(cfg, store, id, prLanded, true)
  if (prLanded) notes.unshift(`${recordedPrLabel(taskFile.prUrl, taskFile.prNumber)} is merged, so the branch counts as landed`)
  return notes
}

// Deletes the task's files in its folder, then its index entry last, so a crash leaves an entry that
// points at nothing rather than files nothing can find.
async function deleteArtefacts(store: Store, task: string) {
  const deleted: string[] = []
  const folder = await readIndex(store, task)
  const files = [
    await legacyBriefPath(store, task),
    await reportPath(store, task),
    await reportPath(store, task, "-standards"),
    await reportPath(store, task, "-spec"),
    await reportPath(store, task, "-pr"),
    await worktreePath(store, task),
    await taskPath(store, task),
  ]
  for (const file of files) {
    if (await exists(file)) {
      await rm(file, { force: true })
      deleted.push(file.slice(store.home.length + 1))
    }
  }
  if (folder) {
    await removeIndex(store, task)
    deleted.push(`${store.stateDir}/index/${task}`)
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
  cfg: Pick<Config, "wikiPath" | "closeWikiLine" | "worktreeBackend" | "worktrunkCommand" | "reviewAxes" | "seams" | "frontier" | "completionRequirements">,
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
  if (!task) throw new Error(`No task record for ${id}. Nothing to close.`)
  const terminal = await validateClose(cfg, store, task, input, journal)
  return finishClose(cfg, store, task, input, options, journal, terminal, generation!.key)
}

async function validateClose(cfg: Parameters<typeof closeTask>[0], store: Store, task: TaskFile, input: CloseInput, journal?: Closure) {
  const decision = transition(task, { type: "close", force: Boolean(input.force), terminal: input.terminal }, { reviewAxes: cfg.reviewAxes })
  if (!decision.ok) throw new Error(decision.refusal)
  const { terminal } = decision.effects[0]
  const missing = terminal === "completed" && completionBlock(task, cfg.completionRequirements)
  if (missing) throw new Error(missing)
  if (journal?.stage !== "checklist" && !input.force && cfg.seams && task?.complexity?.level === "high") {
    const report = await readOptional(await reportPath(store, input.task)) ?? ""
    if (!/^Red:\s*\S/m.test(report)) {
      const reportRel = (await reportPath(store, input.task)).slice(store.home.length + 1)
      throw new Error(
        `${input.task} is rated high and the report has no Red: line. Write the failing test command as Red: in ${reportRel}, then call task_close. Pass force to abandon.`,
      )
    }
  }

  return terminal
}

export async function checkTask(cfg: Config, store: Store, id: string) {
  if (!isTaskId(id)) return "Usage: /chief-check <task-id>"
  const active = await loadTask(store, id)
  const task = active ?? (await listTaskHistory(store, id))[0]
  if (!task) return `No active or archived task for ${id}. Check the task id.`
  const checks = Object.values(task.completionRuns ?? {}).flatMap(run =>
    run?.result.checks?.map(check => `[${run.label}] ${check.kind} ${check.name}: ${check.outcome}`) ?? [])
  const lines = [
    `${id}: ${"terminal" in task ? `archived (${task.terminal})` : task.status}`,
    `Criteria: ${task.ac || "not recorded"}`,
    `Evidence: verify ${task.verify ?? "not recorded"}; ${checks.join("; ") || "no recorded checks"}`,
    `Review: ${task.reviewStale ? "stale" : task.review ?? "not recorded"}; standards ${task.reviewStandards ?? "—"}; spec ${task.reviewSpec ?? "—"}`,
    `Findings: ${task.findings ?? "not recorded"}`, ...(task.reviewFindings ?? []).map(item => JSON.stringify(item)),
  ]
  if (!active) return [...lines, "Next: already archived; no close needed."].join("\n")
  try {
    const saved = await store.load<Closure>("closures", id)
    const journal = saved?.key === (await taskGeneration(store, id)).key ? saved : undefined
    const terminal = await validateClose(cfg, store, active, { task: id, terminal: journal?.terminal, force: journal?.force }, journal)
    if (!journal || journal.stage === "validated" || journal.stage === "archive") {
      if (journal && JSON.stringify(await loadWorktree(store, id)) !== JSON.stringify(journal.binding))
        throw new Error(`Worktree binding changed during close for ${id}. Check the worktree before retrying.`)
      await removeWorktreeIfSafe(cfg, store, active, id, lookupPrMerge)
    }
    lines.push(`Ready (${terminal}). Next: /chief-close ${id}`)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    lines.push(`Blocked. Next: ${reason}`)
    const missing = completionBlock(active, cfg.completionRequirements)
    if (missing && missing !== reason) lines.push(missing)
  }
  return lines.join("\n")
}

async function finishClose(cfg: Parameters<typeof closeTask>[0], store: Store, task: TaskFile, input: CloseInput, options: CloseOptions, journal: Closure | undefined, terminal: TerminalState, key: string) {
  const id = input.task
  const result: CloseResult = journal?.result ?? { task: id, notes: [], deleted: [], wikiFile: undefined, wikiLine: undefined }
  const { notes } = result
  const state: Closure = journal ?? {
    binding: await loadWorktree(store, id),
    key, terminal, force: Boolean(input.force), outcome: input.outcome,
    wikiPath: cfg.wikiPath, stage: "validated", result,
  }
  async function checkpoint(stage: Closure["stage"]) {
    state.stage = stage
    await store.save("closures", id, state)
  }
  if (state.stage === "validated" || state.stage === "archive") {
    if (journal && JSON.stringify(await loadWorktree(store, id)) !== JSON.stringify(state.binding))
      throw new Error(`Worktree binding changed during close for ${id}. Check the worktree before retrying.`)
    const removed = await removeWorktreeIfSafe(cfg, store, task!, id, options.lookupPr ?? lookupPrMerge, async commit => {
      if (!journal) {
        state.commit = commit
        if (cfg.closeWikiLine !== false) {
          const resolved = await resolveTaskBrief(store, id, task?.briefSession)
          const brief = resolved?.text ?? (await readOptional(await legacyBriefPath(store, id)) ?? "")
          const report = await readOptional(await reportPath(store, id)) ?? ""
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
  const current = await loadWorktree(store, id)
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
