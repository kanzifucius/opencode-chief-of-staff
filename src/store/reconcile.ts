import path from "node:path"
import { stripDoneWhenPrefix } from "../policy/brief.ts"
import { taskGeneration } from "./history.ts"
import {
  assertFolderLayout,
  folderPath,
  listTaskFolders,
  reportPath,
  worktreePath,
} from "./layout.ts"
import { listOptional, readOptional } from "./optional.ts"
import { exists, type Store } from "./paths.ts"
import { listTasks } from "./tasks.ts"
import { listWorktrees } from "./worktrees.ts"
import { runSessionKey } from "./runs.ts"
import {
  entryFromTask,
  listSessionBriefs,
  taskBoundToBrief,
  type SessionBrief,
  type SessionTaskEntry,
} from "./session-codec.ts"
import { parseTask } from "./task-codec.ts"
import {
  blockedByCycle,
  formatSeams,
  missingAdvice,
  resolveDependencies,
  terminalStates,
  type TaskFile,
  type TerminalState,
} from "./task-domain.ts"

export const reconciliationCategories = ["run", "task", "worktree", "report", "closure", "dependency", "checklist"] as const
export type ReconciliationCategory = typeof reconciliationCategories[number]

/** Recovery names owned by later tickets. This module does not perform them. */
export const reconciliationRemedies = [
  "resume-closure",
  "rebuild-checklist",
  "reassociate-worktree",
  "resolve-orphan",
  "reconcile-dependency",
] as const
export type ReconciliationRemedy = typeof reconciliationRemedies[number]

export type ReconciliationFinding = {
  category: ReconciliationCategory
  remedy: ReconciliationRemedy
  summary: string
  task?: string
  runId?: string
  session?: string
}

export type Reconciliation = {
  /** True when every compared record agrees. Live work is not a finding. */
  consistent: boolean
  findings: ReconciliationFinding[]
}

const closureStages = ["validated", "archive", "worktree", "wiki", "checklist", "cleanup"] as const
type ClosureStage = typeof closureStages[number]

type Json = Record<string, unknown>
type Archive = {
  task: string
  briefSession?: string
  title?: string
  terminal: TerminalState
  closedAt?: string
}
type ClosureJournal = { key?: string; stage?: string; binding?: unknown; raw: Json }

const isClosureStage = (value: string | undefined): value is ClosureStage =>
  value !== undefined && (closureStages as readonly string[]).includes(value)

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    const record = value as Json
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

function byFinding(a: ReconciliationFinding, b: ReconciliationFinding) {
  return [a.category, a.remedy, a.task ?? "", a.runId ?? "", a.session ?? "", a.summary].join("\0")
    .localeCompare([b.category, b.remedy, b.task ?? "", b.runId ?? "", b.session ?? "", b.summary].join("\0"))
}

function reportTaskId(stem: string, known: ReadonlySet<string>) {
  if (known.has(stem)) return stem
  for (const suffix of ["-standards", "-spec", "-pr"]) {
    if (!stem.endsWith(suffix)) continue
    const base = stem.slice(0, -suffix.length)
    if (base && known.has(base)) return base
  }
  return stem
}

function checklistMatches(task: TaskFile, entry: SessionTaskEntry) {
  const expected = entryFromTask(task, true)
  const done = (value?: string) => stripDoneWhenPrefix(value ?? "")
  return entry.title === expected.title &&
    done(entry.doneWhen) === done(expected.doneWhen) &&
    (entry.ac ?? "") === (expected.ac ?? "") &&
    (formatSeams(entry.seams) ?? "") === (formatSeams(expected.seams) ?? "") &&
    (entry.status ?? "") === (expected.status ?? "") &&
    (entry.blockedBy ?? []).join("\0") === (expected.blockedBy ?? []).join("\0")
}

function closureSummary(id: string, stage: ClosureStage, taskPresent: boolean): Pick<ReconciliationFinding, "remedy" | "summary"> {
  switch (stage) {
    case "validated":
    case "archive":
    case "worktree":
    case "wiki":
      if (!taskPresent) {
        return {
          remedy: "resolve-orphan",
          summary: `Closure for ${id} is at ${stage}, but the task file is already gone. Close will refuse to resume. Restore the task file or remove the journal.`,
        }
      }
      return {
        remedy: "resume-closure",
        summary: `Closure for ${id} stopped at ${stage}. Resume task_close for this generation.`,
      }
    case "checklist":
      return {
        remedy: "resume-closure",
        summary: taskPresent
          ? `Closure for ${id} has reached checklist, but cleanup has not finished. Resume task_close for this generation.`
          : `Closure for ${id} has reached checklist and the task file is gone. Resume task_close to finish cleanup.`,
      }
    case "cleanup":
      return {
        remedy: "resume-closure",
        summary: `Closure for ${id} still has the task file after cleanup started. Resume task_close for this generation.`,
      }
    default: {
      const never: never = stage
      return never
    }
  }
}

/**
 * Read-only comparison of runs, tasks, worktrees, reports, closures, dependencies, and checklists.
 * A queued, running, blocked, needs-decision, in-review, or done task is healthy while its records agree.
 * An unfinished run, a pending blocker, a matching open checklist entry, and a matching worktree are not findings.
 * A held task lock hides that task: a close still inside the lock is not an interrupted closure.
 * Does not write, delete, or repair.
 */
export async function reconcileProject(store: Store): Promise<Reconciliation> {
  const findings: ReconciliationFinding[] = []
  const seen = new Set<string>()
  const locks = await lockedTasks(store)
  const push = (finding: ReconciliationFinding) => {
    if (finding.task && locks.has(finding.task)) return
    const key = JSON.stringify(finding)
    if (seen.has(key)) return
    seen.add(key)
    findings.push(finding)
  }

  const tasks = await readTasks(store, push)
  const archives = await readArchives(store, push)
  const runs = await readJsonMap(store, "runs")
  const sessions = await readJsonMap(store, "run-sessions")
  const worktrees = await readWorktrees(store)
  const closures = await readClosures(store, push)
  const keys = await generationKeys(store, tasks)
  const briefs = await listSessionBriefs(store)
  const known = new Set<string>([...tasks.keys(), ...archives.map((archive) => archive.task), ...closures.keys()])

  const journalFor = (id: string) => applicableJournal(closures.get(id), tasks.has(id), keys.get(id))
  const ownsWorktree = (id: string) => {
    const journal = journalFor(id)
    if (!journal?.stage || !isClosureStage(journal.stage)) return false
    if (journal.stage === "cleanup" && !tasks.has(id)) return false
    return true
  }
  const keepsReports = (id: string) => {
    const journal = journalFor(id)
    if (!journal?.stage || !isClosureStage(journal.stage)) return false
    return journal.stage === "cleanup" ? tasks.has(id) : true
  }

  await noteBadJson(store, "runs", "run", push)
  await noteBadWorktrees(store, push)
  await noteBadJson(store, "run-sessions", "run", push)
  const deletesReports = (id: string) => journalFor(id)?.stage === "cleanup" && tasks.has(id)
  await compareRuns(runs, sessions, tasks, known, deletesReports, push)
  await compareWorktrees(store, worktrees, tasks, archives, ownsWorktree, locks, push)
  await compareReports(store, known, tasks, keepsReports, push)
  await compareClosures(closures, tasks, worktrees, keys, push)
  compareDependencies(tasks, archives, push)
  compareChecklists(tasks, briefs, journalFor, push)

  findings.sort(byFinding)
  return { consistent: findings.length === 0, findings }
}

function stateRel(store: Store, file: string) {
  return path.relative(store.file(), file).split(path.sep).join("/")
}

async function lockedTasks(store: Store) {
  const locked = new Set<string>()
  // Legacy directory locks from builds before chief.sqlite.
  for (const name of await listOptional(store.file("locks"))) {
    if (!name.startsWith(".")) locked.add(name)
  }
  for (const name of await store.listLocks()) {
    if (name.startsWith("task:")) locked.add(name.slice("task:".length))
    else if (!name.includes(":")) locked.add(name)
  }
  return locked
}

async function readTasks(store: Store, push: (finding: ReconciliationFinding) => void) {
  await assertFolderLayout(store)
  const tasks = new Map<string, TaskFile>()
  let unreadable = false
  for (const folder of await listTaskFolders(store)) {
    for (const name of await listOptional(folderPath(store, folder, "tasks"))) {
      if (!name.endsWith(".md") || name.startsWith(".")) continue
      const id = name.slice(0, -3)
      const file = folderPath(store, folder, "tasks", name)
      const body = await readOptional(file)
      if (body === undefined) continue
      try {
        tasks.set(id, parseTask(id, body))
      } catch {
        unreadable = true
        push({
          category: "task",
          remedy: "resolve-orphan",
          task: id,
          summary: `Task file ${store.stateDir}/${stateRel(store, file)} could not be read. Restore the file or remove it.`,
        })
      }
    }
  }
  if (!unreadable) {
    const listed = await listTasks(store)
    tasks.clear()
    for (const file of listed) tasks.set(file.task, file)
  }
  return tasks
}

type WorktreeScan = { records: Map<string, Json>; where: Map<string, string> }

async function readWorktrees(store: Store): Promise<WorktreeScan> {
  await assertFolderLayout(store)
  const records = new Map<string, Json>()
  const where = new Map<string, string>()
  let unreadable = false
  for (const folder of await listTaskFolders(store)) {
    for (const name of await listOptional(folderPath(store, folder, "worktrees"))) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue
      const file = folderPath(store, folder, "worktrees", name)
      const body = await readOptional(file)
      if (body === undefined) continue
      try {
        const value = JSON.parse(body) as unknown
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          unreadable = true
          continue
        }
        const id = name.slice(0, -5)
        records.set(id, value as Json)
        where.set(id, `${store.stateDir}/${stateRel(store, file)}`)
      } catch {
        unreadable = true
      }
    }
  }
  if (!unreadable) await listWorktrees(store)
  return { records, where }
}

async function readArchives(store: Store, push: (finding: ReconciliationFinding) => void) {
  const archives: Archive[] = []
  for (const { id, value } of await store.entries<Json>("history")) {
    const task = text(value.task)
    const terminal = text(value.terminal)
    if (!task || !terminal || !(terminalStates as readonly string[]).includes(terminal)) {
      push({
        category: "task",
        remedy: "resolve-orphan",
        ...(task ? { task } : {}),
        summary: `History record ${id} has no usable task id or terminal state. Restore the archive or remove it.`,
      })
      continue
    }
    archives.push({
      task,
      briefSession: text(value.briefSession),
      title: text(value.title),
      terminal: terminal as TerminalState,
      closedAt: text(value.closedAt),
    })
  }
  // Leftover unreadable JSON files from before the SQLite migrate.
  for (const name of await listOptional(store.file("history"))) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue
    await readJson(store, "history", name, "task", push)
  }
  archives.sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""))
  return archives
}

async function readJsonMap(store: Store, kind: string) {
  const found = new Map<string, Json>()
  for (const { id, value } of await store.entries<Json>(kind)) {
    if (value && typeof value === "object" && !Array.isArray(value)) found.set(id, value)
  }
  return found
}

async function readClosures(store: Store, push: (finding: ReconciliationFinding) => void) {
  const found = new Map<string, ClosureJournal>()
  for (const { id, value: raw } of await store.entries<Json>("closures")) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      push({
        category: "closure",
        remedy: "resolve-orphan",
        task: id,
        summary: `Closure ${id} is not a record. Restore it or remove it.`,
      })
      continue
    }
    found.set(id, { key: text(raw.key), stage: text(raw.stage), binding: raw.binding, raw })
  }
  for (const name of await listOptional(store.file("closures"))) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue
    await readJson(store, "closures", name, "closure", push)
  }
  return found
}

async function generationKeys(store: Store, tasks: ReadonlyMap<string, TaskFile>) {
  const keys = new Map<string, string>()
  for (const id of tasks.keys()) {
    const key = await taskGeneration(store, id).then((generation) => generation.key, () => undefined)
    if (key) keys.set(id, key)
  }
  return keys
}

/** A journal close will still honour. A mismatched generation is ignored, matching task_close. */
function applicableJournal(journal: ClosureJournal | undefined, taskPresent: boolean, key: string | undefined) {
  if (!journal?.stage || !isClosureStage(journal.stage)) return undefined
  if (taskPresent && journal.key !== key) return undefined
  return journal
}

async function noteBadWorktrees(store: Store, push: (finding: ReconciliationFinding) => void) {
  await assertFolderLayout(store)
  for (const folder of await listTaskFolders(store)) {
    for (const name of await listOptional(folderPath(store, folder, "worktrees"))) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue
      const file = folderPath(store, folder, "worktrees", name)
      const body = await readOptional(file)
      if (body === undefined) continue
      const shown = `${store.stateDir}/${stateRel(store, file)}`
      try {
        const value = JSON.parse(body) as unknown
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          push({
            category: "worktree",
            remedy: "resolve-orphan",
            summary: `${shown} is not a record. Restore the file or remove it.`,
          })
        }
      } catch {
        push({
          category: "worktree",
          remedy: "resolve-orphan",
          summary: `${shown} is not valid JSON. Restore the file or remove it.`,
        })
      }
    }
  }
}

async function noteBadJson(
  store: Store,
  kind: string,
  category: ReconciliationCategory,
  push: (finding: ReconciliationFinding) => void,
) {
  for (const name of await listOptional(store.file(kind))) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue
    const body = await readOptional(store.file(kind, name))
    if (body === undefined) continue
    try {
      const value = JSON.parse(body) as unknown
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        push({
          category,
          remedy: "resolve-orphan",
          summary: `${store.stateDir}/${kind}/${name} is not a record. Restore the file or remove it.`,
        })
      }
    } catch {
      push({
        category,
        remedy: "resolve-orphan",
        summary: `${store.stateDir}/${kind}/${name} is not valid JSON. Restore the file or remove it.`,
      })
    }
  }
}

async function parseJsonFile(store: Store, kind: string, name: string) {
  const body = await readOptional(store.file(kind, name))
  if (body === undefined) return undefined
  try {
    return JSON.parse(body) as unknown
  } catch {
    return undefined
  }
}

async function readJson(
  store: Store,
  kind: string,
  name: string,
  category: ReconciliationCategory,
  push: (finding: ReconciliationFinding) => void,
) {
  const body = await readOptional(store.file(kind, name))
  if (body === undefined) return undefined
  try {
    const value = JSON.parse(body) as unknown
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      push({
        category,
        remedy: "resolve-orphan",
        summary: `${store.stateDir}/${kind}/${name} is not a record. Restore the file or remove it.`,
      })
      return undefined
    }
    return value as Json
  } catch {
    push({
      category,
      remedy: "resolve-orphan",
      summary: `${store.stateDir}/${kind}/${name} is not valid JSON. Restore the file or remove it.`,
    })
    return undefined
  }
}

async function compareRuns(
  runs: ReadonlyMap<string, Json>,
  sessions: ReadonlyMap<string, Json>,
  tasks: ReadonlyMap<string, TaskFile>,
  known: ReadonlySet<string>,
  deletesReports: (id: string) => boolean,
  push: (finding: ReconciliationFinding) => void,
) {
  for (const [runId, run] of runs) {
    const task = text(run.task)
    if (!task) {
      push({
        category: "run",
        remedy: "resolve-orphan",
        runId,
        summary: `Run ${runId} has no task id. Restore the run record or remove it.`,
      })
      continue
    }
    if (!known.has(task)) {
      push({
        category: "run",
        remedy: "resolve-orphan",
        runId,
        task,
        summary: `Run ${runId} names ${task}, which has no active record, archive, or closure journal. Remove the orphaned run or restore the task.`,
      })
    }
    const child = text(run.child)
    if (child) {
      const index = sessions.get(runSessionKey(child))
      const ref = index ? text(index.ref) : undefined
      if (ref !== runId) {
        push({
          category: "run",
          remedy: "resolve-orphan",
          runId,
          task,
          summary: ref
            ? `Run ${runId} is bound to child session ${child}, but the session index points at ${ref}.`
            : `Run ${runId} is bound to child session ${child}, but the session index is missing.`,
        })
      }
    }
    // A finish timestamp without a claimed report is not proof of a missing file.
    // Cleanup deletes reports while the task file still exists; an archive no longer has them.
    if (!text(run.finishedAt) || !tasks.has(task) || deletesReports(task)) continue
    const claimed = run.reportWritten === true || (run.result !== undefined && run.result !== null && typeof run.result === "object")
    const report = text(run.report)
    if (!claimed || !report || await exists(report)) continue
    push({
      category: "report",
      remedy: "resolve-orphan",
      runId,
      task,
      summary: `Run ${runId} recorded a report at ${report}, but the file is missing. Restore the report. An unfinished run is not treated as missing.`,
    })
  }

  for (const [key, index] of sessions) {
    const ref = text(index.ref)
    const run = ref ? runs.get(ref) : undefined
    if (!run) {
      push({
        category: "run",
        remedy: "resolve-orphan",
        ...(ref ? { runId: ref } : {}),
        summary: `Session index ${key} points at run ${ref ?? "nothing"}, which has no run record. Remove the orphaned index.`,
      })
      continue
    }
    const child = text(run.child)
    if (!child || runSessionKey(child) !== key) {
      push({
        category: "run",
        remedy: "resolve-orphan",
        runId: ref,
        task: text(run.task),
        summary: `Session index ${key} points at run ${ref}, whose child session does not match this index. Remove the orphaned index.`,
      })
    }
  }
}

async function compareWorktrees(
  store: Store,
  worktrees: WorktreeScan,
  tasks: ReadonlyMap<string, TaskFile>,
  archives: readonly Archive[],
  ownsWorktree: (id: string) => boolean,
  locks: ReadonlySet<string>,
  push: (finding: ReconciliationFinding) => void,
) {
  const archived = new Set(archives.map((archive) => archive.task))
  const paths = new Map<string, string[]>()
  for (const [id, record] of worktrees.records) {
    const named = text(record.task)
    const taskId = named || id
    const tree = text(record.path)
    if (named && named !== id) {
      const file = worktrees.where.get(id) ?? `${store.stateDir}/sessions/_unbound/worktrees/${id}.json`
      push({
        category: "worktree",
        remedy: "reassociate-worktree",
        task: named,
        summary: `${file} says task ${named}, not ${id}. Reassociate the record with the task it names.`,
      })
    }
    if (tree) {
      const ids = paths.get(tree) ?? []
      ids.push(taskId)
      paths.set(tree, ids)
    }
    if (ownsWorktree(taskId)) continue
    if (!tasks.has(taskId) && !archived.has(taskId)) {
      push({
        category: "worktree",
        remedy: "resolve-orphan",
        task: taskId,
        summary: `Worktree record ${taskId} has no active task or terminal archive. Remove the orphaned record or restore the task.`,
      })
      continue
    }
    if (!tasks.has(taskId)) {
      push({
        category: "worktree",
        remedy: "resolve-orphan",
        task: taskId,
        summary: `Worktree record ${taskId} remains after the task was archived. Close should have removed it.`,
      })
      continue
    }
    const task = tasks.get(taskId)!
    if (task.worktree && tree && task.worktree !== tree) {
      push({
        category: "worktree",
        remedy: "reassociate-worktree",
        task: taskId,
        summary: `Task ${taskId} names ${task.worktree}, but the worktree record names ${tree}. Reassociate the worktree with the task.`,
      })
    }
    if (task.branch && text(record.branch) && task.branch !== text(record.branch)) {
      push({
        category: "worktree",
        remedy: "reassociate-worktree",
        task: taskId,
        summary: `Task ${taskId} names branch ${task.branch}, but the worktree record names ${text(record.branch)}. Reassociate the worktree with the task.`,
      })
    }
    if (task.repo && text(record.repo) && task.repo !== text(record.repo)) {
      push({
        category: "worktree",
        remedy: "reassociate-worktree",
        task: taskId,
        summary: `Task ${taskId} names repo ${task.repo}, but the worktree record names ${text(record.repo)}. Reassociate the worktree with the task.`,
      })
    }
    if (!task.worktree && tree) {
      push({
        category: "worktree",
        remedy: "reassociate-worktree",
        task: taskId,
        summary: `Worktree record ${taskId} names ${tree}, but the task does not. Reassociate the worktree or remove the record.`,
      })
    }
    if (tree && !await exists(tree)) {
      push({
        category: "worktree",
        remedy: "reassociate-worktree",
        task: taskId,
        summary: `Worktree record ${taskId} names ${tree}, which is not on disk. A running task whose recorded worktree is present is not reported.`,
      })
    }
  }

  for (const task of tasks.values()) {
    if (!task.worktree || ownsWorktree(task.task) || worktrees.records.has(task.task)) continue
    if ([...worktrees.records.values()].some((record) => text(record.task) === task.task)) continue
    const present = await exists(task.worktree)
    const file = `${store.stateDir}/${stateRel(store, await worktreePath(store, task.task))}`
    push({
      category: "worktree",
      remedy: "reassociate-worktree",
      task: task.task,
      summary: present
        ? `Task ${task.task} names ${task.worktree}, but ${file} is missing. The directory is still on disk. Call task_worktree again so close can record it.`
        : `Task ${task.task} names ${task.worktree}, but there is no worktree record and the path is not on disk. Clear the path or call task_worktree again.`,
    })
  }

  for (const [tree, ids] of paths) {
    const unique = [...new Set(ids)].sort()
    if (unique.length < 2 || unique.some((id) => ownsWorktree(id) || locks.has(id))) continue
    push({
      category: "worktree",
      remedy: "reassociate-worktree",
      summary: `${tree} is recorded for ${unique.join(" and ")}. One task per worktree.`,
    })
  }
}

async function compareReports(
  store: Store,
  known: ReadonlySet<string>,
  tasks: ReadonlyMap<string, TaskFile>,
  keepsReports: (id: string) => boolean,
  push: (finding: ReconciliationFinding) => void,
) {
  await assertFolderLayout(store)
  for (const folder of await listTaskFolders(store)) {
    for (const name of await listOptional(folderPath(store, folder, "reports"))) {
      if (!name.endsWith(".md") || name.startsWith(".") || name.startsWith("_")) continue
      const id = reportTaskId(name.slice(0, -3), known)
      if (tasks.has(id) || keepsReports(id)) continue
      const walked = folderPath(store, folder, "reports", name)
      const suffix = name.startsWith(`${id}-`) ? name.slice(id.length, -3) : ""
      const expected = id ? await reportPath(store, id, suffix) : walked
      const file = expected === walked ? expected : walked
      const shown = `${store.stateDir}/${stateRel(store, file)}`
      if (!known.has(id)) {
        push({
          category: "report",
          remedy: "resolve-orphan",
          summary: `Report ${shown} has no active task, terminal archive, or closure. Remove the orphaned report or restore the task.`,
        })
        continue
      }
      push({
        category: "report",
        remedy: "resolve-orphan",
        task: id,
        summary: `Report ${shown} remains after ${id} was archived. Remove the orphaned report.`,
      })
    }
  }
}

async function compareClosures(
  closures: ReadonlyMap<string, ClosureJournal>,
  tasks: ReadonlyMap<string, TaskFile>,
  worktrees: WorktreeScan,
  keys: ReadonlyMap<string, string>,
  push: (finding: ReconciliationFinding) => void,
) {
  for (const [id, journal] of closures) {
    if (!isClosureStage(journal.stage)) {
      push({
        category: "closure",
        remedy: "resolve-orphan",
        task: id,
        summary: `Closure journal for ${id} has no recognised stage. Restore the journal or remove it.`,
      })
      continue
    }
    const task = tasks.get(id)
    if (task && journal.key !== keys.get(id)) continue
    if (!task && journal.stage === "cleanup") continue
    const record = worktrees.records.get(id)
    const drift = task && record && journal.binding !== undefined && canonical(record) !== canonical(journal.binding)
      ? " The worktree record no longer matches the closure binding, so task_close will refuse until they match."
      : ""
    const next = closureSummary(id, journal.stage, Boolean(task))
    push({ category: "closure", remedy: next.remedy, task: id, summary: `${next.summary}${drift}` })
  }
}

function compareDependencies(
  tasks: ReadonlyMap<string, TaskFile>,
  archives: readonly Archive[],
  push: (finding: ReconciliationFinding) => void,
) {
  const files = [...tasks.values()]
  const deps = resolveDependencies(files, archives)
  for (const task of files) {
    const edges = task.blockedBy ?? []
    if (edges.length && blockedByCycle(task.task, edges, files)) {
      push({
        category: "dependency",
        remedy: "reconcile-dependency",
        task: task.task,
        summary: `blockedBy for ${task.task} cycles. Correct the edge.`,
      })
    }
    for (const edge of deps.describe(task)) {
      if (edge.state === "pending" || edge.state === "completed") continue
      if (edge.state === "missing") {
        const elsewhere = files.find((item) => item.task === edge.id && item.briefSession !== task.briefSession)
        push({
          category: "dependency",
          remedy: "reconcile-dependency",
          task: task.task,
          summary: elsewhere
            ? `${task.task} is blocked by ${edge.id}, which is on session brief ${elsewhere.briefSession ?? "another brief"}, not ${task.briefSession ?? "this task's brief"}. Open the task on that brief or drop the edge.`
            : `${task.task} is blocked by ${edge.id}, which has no task record. ${missingAdvice}`,
        })
        continue
      }
      push({
        category: "dependency",
        remedy: "reconcile-dependency",
        task: task.task,
        summary: `${task.task} is blocked by ${edge.id}, which was ${edge.state}. Choose a replacement or correct the edge.`,
      })
    }
  }
}

function compareChecklists(
  tasks: ReadonlyMap<string, TaskFile>,
  briefs: readonly SessionBrief[],
  journalFor: (id: string) => ClosureJournal | undefined,
  push: (finding: ReconciliationFinding) => void,
) {
  for (const brief of briefs) {
    const live = [...tasks.values()].filter((task) => taskBoundToBrief(task, brief))
    const seen = new Set<string>()
    for (const entry of brief.tasks) {
      if (seen.has(entry.id)) {
        push({
          category: "checklist",
          remedy: "rebuild-checklist",
          task: entry.id,
          session: brief.session,
          summary: `Checklist for ${brief.session} lists ${entry.id} more than once. Rebuild the checklist.`,
        })
        continue
      }
      seen.add(entry.id)
      const task = live.find((item) => item.task === entry.id)
      if (!task) {
        if (entry.open) {
          push({
            category: "checklist",
            remedy: "rebuild-checklist",
            task: entry.id,
            session: brief.session,
            summary: `Checklist for ${brief.session} still has ${entry.id} open, and no bound task supplies it. Rebuild the checklist.`,
          })
        }
        continue
      }
      const stage = journalFor(task.task)?.stage
      const checkedOff = stage === "checklist" || stage === "cleanup"
      if (checkedOff) {
        if (entry.open) {
          push({
            category: "checklist",
            remedy: "rebuild-checklist",
            task: task.task,
            session: brief.session,
            summary: `Closure for ${task.task} has reached checklist, but session brief ${brief.session} still has it open. Rebuild the checklist.`,
          })
        }
        continue
      }
      if (!entry.open) {
        push({
          category: "checklist",
          remedy: "rebuild-checklist",
          task: task.task,
          session: brief.session,
          summary: `Checklist for ${brief.session} lists ${task.task} as closed, but the task is still ${task.status}. Rebuild the checklist.`,
        })
        continue
      }
      if (!checklistMatches(task, entry)) {
        push({
          category: "checklist",
          remedy: "rebuild-checklist",
          task: task.task,
          session: brief.session,
          summary: `Checklist for ${brief.session} does not match ${task.task}. Rebuild the checklist from the task record.`,
        })
      }
    }
    for (const task of live) {
      if (seen.has(task.task)) continue
      const stage = journalFor(task.task)?.stage
      const checkedOff = stage === "checklist" || stage === "cleanup"
      push({
        category: "checklist",
        remedy: "rebuild-checklist",
        task: task.task,
        session: brief.session,
        summary: checkedOff
          ? `Closure for ${task.task} has reached checklist, but session brief ${brief.session} has no closed entry. Rebuild the checklist.`
          : `Task ${task.task} is bound to session brief ${brief.session}, but the checklist does not list it. Rebuild the checklist.`,
      })
    }
  }

  for (const task of tasks.values()) {
    if (!task.briefSession) continue
    if (briefs.some((brief) => taskBoundToBrief(task, brief))) continue
    push({
      category: "checklist",
      remedy: "resolve-orphan",
      task: task.task,
      summary: `Task ${task.task} records brief_session ${task.briefSession}, and no session brief has that key. Restore the brief or clear the binding.`,
    })
  }
}
