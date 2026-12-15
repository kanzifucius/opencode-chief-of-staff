import { rm } from "node:fs/promises"
import { runFile } from "./exec.ts"
import path from "node:path"
import { isSqliteKind } from "./db.ts"
import { listTaskHistory, taskGeneration, type TerminalTask } from "./history.ts"
import { folderPath, listTaskFolders, taskPath, worktreePath } from "./layout.ts"
import { listOptional, readOptional } from "./optional.ts"
import { exists, isTaskId, type Store } from "./paths.ts"
import { reconcileProject, type ReconciliationFinding, type ReconciliationRemedy } from "./reconcile.ts"
import { runSessionKey } from "./runs.ts"
import { loadSessionBrief } from "./session-codec.ts"
import { syncSessionChecklist } from "./session-checklist.ts"
import { blockedByCycle, resolveDependencies, type TaskFile } from "./task-domain.ts"
import { listTasks, loadTask, upsertTask, type TaskPatch } from "./tasks.ts"
import { listWorktrees, removeWorktree, saveWorktree, type Worktree } from "./worktrees.ts"

/**
 * Targeted recovery for reconcileProject remedies.
 * recommendContinuation stays read-only: this module does not choose the next task to start.
 * Worktree alignment runs before closure resume. Dependencies are corrected before the checklist
 * is rebuilt from the task records. Orphans are last, after a resumed close has deleted the files it owns.
 * A second call writes nothing that the first call already settled. A skip leaves the record in place.
 */
export const recoveryActions = ["worktree", "closure", "dependency", "checklist", "orphan"] as const
export type RecoveryAction = (typeof recoveryActions)[number]

export type RecoveryRequest = {
  /** Limit the pass to one action. Omit to run every action. */
  action?: RecoveryAction
  /** Limit the pass to findings for this task id. */
  task?: string
}

export type RecoveryOutcome = "applied" | "unchanged" | "skipped"

export type RecoveryChange = {
  action: ReconciliationRemedy
  outcome: RecoveryOutcome
  summary: string
  task?: string
  session?: string
  runId?: string
}

export type RecoveryReport = {
  changes: RecoveryChange[]
  remaining: number
  consistent: boolean
}

/** Resumes one interrupted close. task_close is the implementation; this module does not restage the journal. */
export type ClosureResume = (task: string) => Promise<{ notes?: string[]; deleted?: string[] } | undefined>

const remedyOf = {
  worktree: "reassociate-worktree",
  closure: "resume-closure",
  dependency: "reconcile-dependency",
  checklist: "rebuild-checklist",
  orphan: "resolve-orphan",
} as const satisfies Record<RecoveryAction, ReconciliationRemedy>

type Json = Record<string, unknown>
const closureStages = ["validated", "archive", "worktree", "wiki", "checklist", "cleanup"] as const
type ClosureStage = (typeof closureStages)[number]

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const safeKey = (id: string) => /^[A-Za-z0-9][\w.-]*$/.test(id) && !id.includes("..") && !id.includes("/") && !id.includes("\\")
const isStage = (value: string | undefined): value is ClosureStage =>
  value !== undefined && (closureStages as readonly string[]).includes(value)

export async function recoverProject(store: Store, request: RecoveryRequest = {}, resumeClose?: ClosureResume): Promise<RecoveryReport> {
  const before = await reconcileProject(store)
  const selected = request.action ? [request.action] : [...recoveryActions]
  const changes: RecoveryChange[] = []
  for (const action of selected) {
    const findings = before.findings.filter((finding) => finding.remedy === remedyOf[action] && matchesTask(finding, request.task))
    let produced: RecoveryChange[]
    try {
      produced = findings.length ? await runAction(store, action, findings, resumeClose) : []
    } catch (error) {
      produced = [change(action, "skipped", `${failure(action)} ${message(error)} Records already written were left in place.`)]
    }
    changes.push(...(produced.length ? produced : [change(action, "unchanged", settled(action, request.task))]))
  }
  const after = await reconcileProject(store)
  return { changes, remaining: after.findings.length, consistent: after.consistent }
}

async function runAction(store: Store, action: RecoveryAction, findings: ReconciliationFinding[], resumeClose?: ClosureResume) {
  switch (action) {
    case "worktree":
      return reassociateWorktrees(store, findings)
    case "closure":
      return resumeClosures(findings, resumeClose)
    case "dependency":
      return reconcileEdges(store, findings)
    case "checklist":
      return rebuildChecklists(store, findings)
    case "orphan":
      return resolveOrphans(store, findings)
    default: {
      const never: never = action
      return never
    }
  }
}

async function reassociateWorktrees(store: Store, findings: ReconciliationFinding[]) {
  const changes: RecoveryChange[] = []
  const seen = new Set<string>()
  for (const finding of findings) {
    if (!finding.task) {
      changes.push(change("worktree", "skipped", `Left the shared worktree. ${finding.summary} No record or directory was removed.`, finding))
      continue
    }
    if (seen.has(finding.task)) continue
    seen.add(finding.task)
    changes.push(...await reassociateTask(store, finding.task))
  }
  return changes
}

async function reassociateTask(store: Store, taskId: string): Promise<RecoveryChange[]> {
  if (!isTaskId(taskId)) {
    return [change("worktree", "skipped", `Left the worktree record for ${taskId}. The id is not a task id, so nothing was moved.`, { task: taskId })]
  }
  if (await closureOwns(store, taskId)) {
    return [change("worktree", "skipped", `Left the worktree record for ${taskId}. An interrupted close still owns it, so the record was not moved.`, { task: taskId })]
  }
  const located = await locateRecord(store, taskId)
  if (located && "error" in located) return [change("worktree", "skipped", located.error, { task: taskId })]
  const task = await loadTaskSafe(store, taskId)
  if (located && located.fileId !== taskId) {
    if (!task) {
      return [change("worktree", "skipped", `Left ${located.shown}. ${taskId} has no task file, so the record was not moved.`, { task: taskId })]
    }
    const direct = await readWorktreeRecord(store, taskId)
    if (!direct.ok) {
      return [change("worktree", "skipped", `Left the worktree record for ${taskId}. The file could not be read, so it was not replaced.`, { task: taskId })]
    }
    if (direct.value) {
      const named = await worktreeShown(store, taskId)
      return [change("worktree", "skipped", `Left ${located.shown}. ${named} already exists, so the record was not moved.`, { task: taskId })]
    }
    if (!safeKey(located.fileId)) {
      return [change("worktree", "skipped", `Left ${located.shown}. The file name is not a task id, so it was not moved.`, { task: taskId })]
    }
    const moved = { ...located.record, task: taskId }
    await saveWorktree(store, taskId, moved as unknown as Worktree)
    await rm(located.file, { force: true })
    const aligned = await alignWorktree(store, taskId, task, moved)
    const kept = aligned.filter((item) => item.outcome !== "unchanged")
    return [change("worktree", "applied", `Moved the worktree record from ${located.fileId} to ${taskId}. The directory was not moved.`, { task: taskId }), ...kept]
  }
  return alignWorktree(store, taskId, task, located?.record)
}

async function alignWorktree(store: Store, taskId: string, task: TaskFile | undefined, record: Json | undefined): Promise<RecoveryChange[]> {
  const taskPath = task?.worktree?.trim() || undefined
  const recordPath = text(record?.path)
  if (task && record && taskPath && recordPath && taskPath !== recordPath) {
    const taskOnDisk = await exists(taskPath)
    const recordOnDisk = await exists(recordPath)
    if (taskOnDisk && recordOnDisk) {
      return [change("worktree", "skipped", `Left ${taskId} at ${taskPath} and the worktree record at ${recordPath}. Both directories were kept.`, { task: taskId })]
    }
    if (!taskOnDisk && !recordOnDisk) {
      return [change("worktree", "skipped", `Left the worktree paths for ${taskId}. Neither ${taskPath} nor ${recordPath} is on disk, so neither directory was created.`, { task: taskId })]
    }
    if (recordOnDisk) {
      await upsertTask(store, taskId, patchFromRecord(record, recordPath))
      return [change("worktree", "applied", `Pointed ${taskId} at ${recordPath}. ${taskPath} is not on disk and was not created. The directory at ${recordPath} was left in place.`, { task: taskId })]
    }
    await saveWorktree(store, taskId, recordFromTask(record, task, taskPath) as unknown as Worktree)
    return [change("worktree", "applied", `Pointed the worktree record for ${taskId} at ${taskPath}. ${recordPath} is not on disk and was not created. The directory was left in place.`, { task: taskId })]
  }
  if (record && task && !taskPath && recordPath) {
    if (!await exists(recordPath)) {
      return [change("worktree", "skipped", `Left the worktree record for ${taskId}. ${recordPath} is not on disk and was not created.`, { task: taskId })]
    }
    await upsertTask(store, taskId, patchFromRecord(record, recordPath))
    return [change("worktree", "applied", `Recorded ${recordPath} on ${taskId}. The directory was left in place.`, { task: taskId })]
  }
  if (task && taskPath && !record) {
    if (!await exists(taskPath)) {
      await upsertTask(store, taskId, { worktree: "" })
      return [change("worktree", "applied", `Cleared the missing worktree path ${taskPath} on ${taskId}. The directory was not created.`, { task: taskId })]
    }
    await saveWorktree(store, taskId, await adoptedRecord(task, taskPath))
    return [change("worktree", "applied", `Recorded the existing worktree ${taskPath} for ${taskId} as adopted. The directory was left in place.`, { task: taskId })]
  }
  if (task && record && taskPath && recordPath && taskPath === recordPath) {
    if (!await exists(taskPath)) {
      return [change("worktree", "skipped", `Left ${taskPath} on ${taskId}. The directory is not on disk and was not created.`, { task: taskId })]
    }
    const branchTask = task.branch?.trim() || undefined
    const branchRecord = text(record.branch)
    const repoTask = task.repo?.trim() || undefined
    const repoRecord = text(record.repo)
    if (branchTask && branchRecord && branchTask !== branchRecord) {
      return [change("worktree", "skipped", `Left branch ${branchTask} on ${taskId} and ${branchRecord} on the worktree record. The checkout was not changed.`, { task: taskId })]
    }
    if (repoTask && repoRecord && repoTask !== repoRecord) {
      return [change("worktree", "skipped", `Left repo ${repoTask} on ${taskId} and ${repoRecord} on the worktree record. The directory was not moved.`, { task: taskId })]
    }
    const patch: TaskPatch = {}
    if (!branchTask && branchRecord) patch.branch = branchRecord
    if (!repoTask && repoRecord) patch.repo = repoRecord
    const recordPatch: Json = { ...record }
    if (!branchRecord && branchTask) recordPatch.branch = branchTask
    if (!repoRecord && repoTask) recordPatch.repo = repoTask
    if (Object.keys(patch).length) await upsertTask(store, taskId, patch)
    if (recordPatch.branch !== record.branch || recordPatch.repo !== record.repo) await saveWorktree(store, taskId, recordPatch as unknown as Worktree)
    if (Object.keys(patch).length || recordPatch.branch !== record.branch || recordPatch.repo !== record.repo) {
      return [change("worktree", "applied", `Filled the blank worktree fields for ${taskId} from the side that already had them. The directory was left in place.`, { task: taskId })]
    }
  }
  return [change("worktree", "unchanged", `Worktree for ${taskId} already matches the task.`, { task: taskId })]
}

async function resumeClosures(findings: ReconciliationFinding[], resumeClose?: ClosureResume) {
  const changes: RecoveryChange[] = []
  const seen = new Set<string>()
  for (const finding of findings) {
    if (!finding.task || seen.has(finding.task)) continue
    seen.add(finding.task)
    if (!resumeClose) {
      changes.push(change("closure", "skipped", `Left the close for ${finding.task}. No close runner was provided, so the journal was left in place.`, finding))
      continue
    }
    if (!isTaskId(finding.task)) {
      changes.push(change("closure", "skipped", `Left the close for ${finding.task}. The id is not a task id, so task_close was not called.`, finding))
      continue
    }
    try {
      const result = await resumeClose(finding.task)
      const notes = result?.notes?.filter(Boolean) ?? []
      const deleted = result?.deleted ?? []
      const parts = [`Resumed the close for ${finding.task}.`]
      if (notes.length) parts.push(notes.join(" "))
      if (deleted.length) parts.push(`Deleted: ${deleted.join(", ")}.`)
      changes.push(change("closure", "applied", parts.join(" "), finding))
    } catch (error) {
      changes.push(change("closure", "skipped", `Left the close for ${finding.task}. ${message(error)}`, finding))
    }
  }
  return changes
}

async function reconcileEdges(store: Store, findings: ReconciliationFinding[]) {
  const wanted = new Set(findings.flatMap((finding) => finding.task ? [finding.task] : []))
  let files: TaskFile[]
  let history: TerminalTask[]
  try {
    files = await listTasks(store)
    history = await listTaskHistory(store)
  } catch (error) {
    return [...wanted].map((task) => change("dependency", "skipped", `Left blockedBy on ${task}. The records could not be read (${message(error)}), so no edge was dropped.`, { task }))
  }
  const deps = resolveDependencies(files, history)
  const changes: RecoveryChange[] = []
  for (const task of files) {
    if (!wanted.has(task.task)) continue
    wanted.delete(task.task)
    const edges = task.blockedBy ?? []
    const drop = new Set<string>()
    const notes: RecoveryChange[] = []
    for (const edge of deps.describe(task)) {
      if (edge.state === "pending" || edge.state === "completed") continue
      const where = completedElsewhere(task, edge.id, files, history)
      if (where) {
        drop.add(edge.id)
        notes.push(change("dependency", "applied", `Dropped blockedBy ${edge.id} on ${task.task}. ${edge.id} is already completed on session brief ${where}. Both task records were kept.`, { task: task.task }))
        continue
      }
      const elsewhere = files.find((item) => item.task === edge.id && (item.briefSession ?? "") !== (task.briefSession ?? ""))
      if (elsewhere && elsewhere.status !== "done") {
        notes.push(change("dependency", "skipped", `Left ${task.task} blocked by ${edge.id}. ${edge.id} is still ${elsewhere.status} on session brief ${elsewhere.briefSession ?? "another brief"}.`, { task: task.task }))
        continue
      }
      if (edge.state === "missing") {
        notes.push(change("dependency", "skipped", `Left ${task.task} blocked by ${edge.id}. There is no completed record to bind, so the edge was kept.`, { task: task.task }))
        continue
      }
      notes.push(change("dependency", "skipped", `Left ${task.task} blocked by ${edge.id}, which was ${edge.state}. The edge was kept.`, { task: task.task }))
    }
    const still = edges.filter((id) => !drop.has(id))
    if (drop.size) await upsertTask(store, task.task, { blockedBy: still })
    if (still.length && blockedByCycle(task.task, still, files)) {
      const detail = drop.size
        ? "Completed edges were dropped. The remaining cycle was left in place."
        : "No edge was dropped to break it."
      notes.unshift(change("dependency", "skipped", `Left the blockedBy cycle on ${task.task}. ${detail}`, { task: task.task }))
    }
    changes.push(...(notes.length ? notes : [change("dependency", "unchanged", `Dependencies for ${task.task} already match.`, { task: task.task })]))
  }
  for (const task of wanted) {
    changes.push(change("dependency", "unchanged", `No dependency to reconcile for ${task}.`, { task }))
  }
  return changes
}

async function rebuildChecklists(store: Store, findings: ReconciliationFinding[]) {
  const sessions: string[] = []
  const changes: RecoveryChange[] = []
  for (const finding of findings) {
    if (!finding.session) {
      changes.push(change("checklist", "skipped", "Left a checklist finding with no session brief.", finding))
      continue
    }
    if (!sessions.includes(finding.session)) sessions.push(finding.session)
  }
  for (const session of sessions) {
    try {
      const before = await loadSessionBrief(store, session)
      if (!before) {
        changes.push(change("checklist", "skipped", `No session brief for ${session}. The checklist was not rebuilt.`, { session }))
        continue
      }
      const after = await syncSessionChecklist(store, session)
      if (!after) {
        changes.push(change("checklist", "skipped", `No session brief for ${session}. The checklist was not rebuilt.`, { session }))
        continue
      }
      if (after.body === before.body) {
        changes.push(change("checklist", "unchanged", `Checklist for ${session} already matches the task records.`, { session }))
        continue
      }
      changes.push(change("checklist", "applied", `Rebuilt the checklist for ${session} from the task records. Goal, scope, and decisions were left in place.`, { session }))
    } catch (error) {
      changes.push(change("checklist", "skipped", `Left the checklist for ${session}. ${message(error)}`, { session }))
    }
  }
  return changes
}

async function resolveOrphans(store: Store, findings: ReconciliationFinding[]) {
  const changes: RecoveryChange[] = []
  const removedRuns = new Set<string>()
  const removedIndexes = new Set<string>()
  const runs = findings.filter((finding) => finding.category === "run" && !finding.summary.startsWith("Session index"))
  const indexes = findings.filter((finding) => finding.category === "run" && finding.summary.startsWith("Session index"))
  const rest = findings.filter((finding) => finding.category !== "run")
  for (const finding of runs) changes.push(await resolveRun(store, finding, removedRuns, removedIndexes))
  for (const finding of indexes) {
    const key = /^Session index ([a-f0-9]{64}) /.exec(finding.summary)?.[1]
    if (key && removedIndexes.has(key)) continue
    changes.push(await resolveIndex(store, finding, removedRuns, removedIndexes))
  }
  for (const finding of rest) changes.push(await resolveOther(store, finding))
  return changes
}

async function resolveRun(store: Store, finding: ReconciliationFinding, removedRuns: Set<string>, removedIndexes: Set<string>) {
  if (unreadable(finding)) return change("orphan", "skipped", `Left the run record. The file could not be read, so it was not removed.`, finding)
  const runId = finding.runId
  if (!runId || !safeKey(runId)) return change("orphan", "skipped", `Left run ${runId ?? "record"}. The id is not a safe file name, so it was not removed.`, finding)
  if (removedRuns.has(runId)) return change("orphan", "unchanged", `Run ${runId} is already removed.`, finding)
  const parsed = await readRecord(store, "runs", runId)
  if (!parsed.ok) return change("orphan", "skipped", `Left run ${runId}. The file could not be read, so it was not removed.`, finding)
  if (!parsed.value) return change("orphan", "unchanged", `Run ${runId} is already gone.`, finding)
  const task = text(parsed.value.task)
  const onDisk = task ? await exists(await taskPath(store, task)) : false
  const known = task ? await taskKnown(store, task) : false
  if (!task || (!known && !onDisk)) {
    await store.remove("runs", runId)
    removedRuns.add(runId)
    const indexes = await removeIndexes(store, runId, removedIndexes)
    const extra = indexes.length ? ` Removed session index ${indexes.join(", ")}.` : ""
    return change("orphan", "applied", `Removed orphaned run ${runId}.${extra} No task file was deleted.`, finding)
  }
  if (!known && onDisk) {
    return change("orphan", "skipped", `Left run ${runId}. The task file for ${task} is still on disk, so the run was kept.`, finding)
  }
  const child = text(parsed.value.child)
  if (!child) return change("orphan", "skipped", `Left run ${runId}. There is no child session to index, and the run was kept.`, finding)
  const key = runSessionKey(child)
  const index = await readRecord(store, "run-sessions", key)
  if (!index.ok) return change("orphan", "skipped", `Left the session index for run ${runId}. The file could not be read, so it was not replaced.`, finding)
  if (!index.value) {
    await store.save("run-sessions", key, { ref: runId })
    return change("orphan", "applied", `Restored the session index for run ${runId}. The run record was kept.`, finding)
  }
  if (text(index.value.ref) !== runId) {
    return change("orphan", "skipped", `Left session index ${key} pointing at ${text(index.value.ref)}. Run ${runId} was kept.`, finding)
  }
  return change("orphan", "unchanged", `Session index for run ${runId} already matches.`, finding)
}

async function resolveIndex(store: Store, finding: ReconciliationFinding, removedRuns: Set<string>, removedIndexes: Set<string>) {
  if (unreadable(finding)) return change("orphan", "skipped", `Left the session index. The file could not be read, so it was not removed.`, finding)
  const key = /^Session index ([a-f0-9]{64}) /.exec(finding.summary)?.[1]
  if (!key) return change("orphan", "skipped", "Left the session index. Its file name was not recognised, so it was not removed.", finding)
  const parsed = await readRecord(store, "run-sessions", key)
  if (!parsed.ok) return change("orphan", "skipped", `Left session index ${key}. The file could not be read, so it was not removed.`, finding)
  if (!parsed.value) return change("orphan", "unchanged", `Session index ${key} is already gone.`, finding)
  const ref = text(parsed.value.ref)
  if (ref && removedRuns.has(ref)) {
    await store.remove("run-sessions", key)
    removedIndexes.add(key)
    return change("orphan", "applied", `Removed session index ${key} after run ${ref} was removed.`, finding)
  }
  const run = ref && safeKey(ref) ? await readRecord(store, "runs", ref) : undefined
  const child = run?.ok ? text(run.value?.child) : undefined
  if (run?.ok && run.value && child && runSessionKey(child) === key) {
    return change("orphan", "unchanged", `Session index ${key} already matches run ${ref}.`, finding)
  }
  await store.remove("run-sessions", key)
  removedIndexes.add(key)
  return change("orphan", "applied", `Removed orphaned session index ${key}. The run record was kept.`, finding)
}

async function resolveOther(store: Store, finding: ReconciliationFinding) {
  if (unreadable(finding)) {
    return change("orphan", "skipped", `Left the ${finding.category} record${finding.task ? ` for ${finding.task}` : ""}. The file could not be read, so it was not removed.`, finding)
  }
  switch (finding.category) {
    case "report":
      return change("orphan", "skipped", `Left the report${finding.task ? ` for ${finding.task}` : ""}. The file was kept.`, finding)
    case "task":
      return change("orphan", "skipped", `Left the task or history record${finding.task ? ` for ${finding.task}` : ""}. A file that could not be read was kept.`, finding)
    case "checklist":
      return change("orphan", "skipped", `Left brief_session on ${finding.task ?? "the task"}. No session brief was created or cleared.`, finding)
    case "worktree":
      return resolveWorktreeOrphan(store, finding)
    case "closure":
      return resolveClosureOrphan(store, finding)
    case "run":
      return change("orphan", "unchanged", "Run findings are handled with the run records.", finding)
    case "dependency":
      return change("orphan", "skipped", `Left the dependency on ${finding.task ?? "the task"}. Orphan resolution does not change blockedBy.`, finding)
    default: {
      const never: never = finding.category
      return never
    }
  }
}

async function resolveWorktreeOrphan(store: Store, finding: ReconciliationFinding) {
  const task = finding.task
  if (!task || !safeKey(task)) return change("orphan", "skipped", `Left the worktree record${task ? ` for ${task}` : ""}. The id is not a safe file name, so it was not removed.`, finding)
  const parsed = await readWorktreeRecord(store, task)
  if (!parsed.ok) return change("orphan", "skipped", `Left the worktree record for ${task}. The file could not be read, so it was not removed.`, finding)
  if (!parsed.value) return change("orphan", "unchanged", `Worktree record ${task} is already gone.`, finding)
  const tree = text(parsed.value.path)
  if (tree && await exists(tree)) {
    return change("orphan", "skipped", `Left worktree ${tree} for ${task}. The directory and its record were kept.`, finding)
  }
  await removeWorktree(store, task)
  const where = tree ? ` ${tree} is not on disk.` : ""
  return change("orphan", "applied", `Removed the worktree record for ${task}.${where} No directory was removed.`, finding)
}

async function resolveClosureOrphan(store: Store, finding: ReconciliationFinding) {
  const task = finding.task
  if (!task || !safeKey(task)) return change("orphan", "skipped", `Left the closure journal${task ? ` for ${task}` : ""}. The id is not a safe file name, so it was not removed.`, finding)
  const parsed = await readRecord(store, "closures", task)
  if (!parsed.ok) return change("orphan", "skipped", `Left the closure journal for ${task}. The file could not be read, so it was not removed.`, finding)
  if (!parsed.value) return change("orphan", "unchanged", `Closure journal ${task} is already gone.`, finding)
  const stage = text(parsed.value.stage)
  if (!isStage(stage)) {
    return change("orphan", "skipped", `Left the closure journal for ${task}. The stage was not recognised, so the journal was not removed.`, finding)
  }
  if (await exists(await taskPath(store, task))) {
    return change("orphan", "skipped", `Left the closure journal for ${task}. The task file is still on disk, so the close was not discarded.`, finding)
  }
  const early = stage === "validated" || stage === "archive" || stage === "worktree" || stage === "wiki"
  if (!early) return change("orphan", "unchanged", `Closure journal for ${task} is already at ${stage}.`, finding)
  await store.remove("closures", task)
  return change("orphan", "applied", `Removed the closure journal for ${task} at ${stage}. The task file is already gone, so the close was not resumed.`, finding)
}

function completedElsewhere(task: TaskFile, edgeId: string, files: readonly TaskFile[], history: readonly TerminalTask[]) {
  const same = (brief?: string) => (brief ?? "") === (task.briefSession ?? "")
  if (files.some((item) => item.task === edgeId && same(item.briefSession))) return undefined
  const live = files.find((item) => item.task === edgeId && !same(item.briefSession))
  if (live) return live.status === "done" ? (live.briefSession ?? "another brief") : undefined
  const archived = history.find((item) => item.task === edgeId && !same(item.briefSession))
  if (archived?.terminal === "completed") return archived.briefSession ?? "another brief"
  return undefined
}

async function taskKnown(store: Store, task: string) {
  if (await loadTaskSafe(store, task)) return true
  if (await store.load("closures", task)) return true
  for (const { value } of await store.entries<{ task?: unknown }>("history")) {
    if (text(value?.task) === task) return true
  }
  // Leftover unreadable JSON from before the SQLite migrate.
  for (const name of await listOptional(store.file("history"))) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue
    const parsed = await readRecord(store, "history", name.slice(0, -5))
    if (parsed.ok && text(parsed.value?.task) === task) return true
  }
  return false
}

async function removeIndexes(store: Store, runId: string, removed: Set<string>) {
  const keys: string[] = []
  for (const { id: key, value } of await store.entries<{ ref?: unknown }>("run-sessions")) {
    if (!/^[a-f0-9]{64}$/.test(key)) continue
    if (text(value?.ref) !== runId) continue
    await store.remove("run-sessions", key)
    removed.add(key)
    keys.push(key)
  }
  return keys
}

/** A journal close will still honour. Moving its worktree record would make task_close refuse. */
async function closureOwns(store: Store, taskId: string) {
  const parsed = await readRecord(store, "closures", taskId)
  if (!parsed.ok || !parsed.value || !isStage(text(parsed.value.stage))) return false
  const task = await loadTaskSafe(store, taskId)
  if (!task) return false
  try {
    return text(parsed.value.key) === (await taskGeneration(store, taskId)).key
  } catch {
    return false
  }
}

function stateRel(store: Store, file: string) {
  return path.relative(store.file(), file).split(path.sep).join("/")
}

async function worktreeShown(store: Store, task: string) {
  return `${store.stateDir}/${stateRel(store, await worktreePath(store, task))}`
}

async function findWorktreeFile(store: Store, fileId: string) {
  const indexed = await worktreePath(store, fileId)
  if (await exists(indexed)) return indexed
  for (const folder of await listTaskFolders(store)) {
    const file = folderPath(store, folder, "worktrees", `${fileId}.json`)
    if (await exists(file)) return file
  }
  return undefined
}

async function readWorktreeRecord(store: Store, fileId: string): Promise<{ ok: true; value?: Json; file?: string } | { ok: false }> {
  if (!safeKey(fileId)) return { ok: false }
  const file = await findWorktreeFile(store, fileId)
  if (!file) return { ok: true }
  const body = await readOptional(file)
  if (body === undefined) return { ok: true }
  try {
    const value = JSON.parse(body) as unknown
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false }
    return { ok: true, value: value as Json, file }
  } catch {
    return { ok: false }
  }
}

async function locateRecord(store: Store, taskId: string): Promise<{ fileId: string; record: Json; file: string; shown: string } | { error: string } | undefined> {
  const direct = await readWorktreeRecord(store, taskId)
  if (!direct.ok) return { error: `Left the worktree record for ${taskId}. The file could not be read, so it was not replaced.` }
  if (direct.value && direct.file) {
    return { fileId: taskId, record: direct.value, file: direct.file, shown: `${store.stateDir}/${stateRel(store, direct.file)}` }
  }
  try {
    await listWorktrees(store)
  } catch (error) {
    return { error: `Left the worktree record for ${taskId}. The records could not be read (${error instanceof Error ? error.message : String(error)}).` }
  }
  for (const folder of await listTaskFolders(store)) {
    for (const name of await listOptional(folderPath(store, folder, "worktrees"))) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue
      const fileId = name.slice(0, -5)
      const file = folderPath(store, folder, "worktrees", name)
      const body = await readOptional(file)
      if (body === undefined) continue
      try {
        const value = JSON.parse(body) as unknown
        if (!value || typeof value !== "object" || Array.isArray(value)) continue
        if (text((value as Json).task) !== taskId) continue
        return { fileId, record: value as Json, file, shown: `${store.stateDir}/${stateRel(store, file)}` }
      } catch {
        continue
      }
    }
  }
  return undefined
}

async function loadTaskSafe(store: Store, task: string) {
  try {
    return await loadTask(store, task)
  } catch {
    return undefined
  }
}

async function readRecord(store: Store, kind: string, id: string): Promise<{ ok: true; value?: Json } | { ok: false }> {
  if (!safeKey(id)) return { ok: false }
  if (isSqliteKind(kind)) {
    try {
      const value = await store.load<Json>(kind, id)
      if (value !== undefined) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false }
        return { ok: true, value }
      }
    } catch {
      return { ok: false }
    }
  }
  // Leftover files from before the SQLite migrate, or non-SQLite kinds.
  const body = await readOptional(store.file(kind, `${id}.json`))
  if (body === undefined) return { ok: true }
  try {
    const value = JSON.parse(body) as unknown
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false }
    return { ok: true, value: value as Json }
  } catch {
    return { ok: false }
  }
}

function patchFromRecord(record: Json, path: string): TaskPatch {
  const patch: TaskPatch = { worktree: path }
  const branch = text(record.branch)
  const repo = text(record.repo)
  if (branch) patch.branch = branch
  if (repo) patch.repo = repo
  return patch
}

function recordFromTask(record: Json, task: TaskFile, path: string): Json {
  return {
    ...record,
    task: task.task,
    path,
    ...(task.branch ? { branch: task.branch } : {}),
    ...(task.repo ? { repo: task.repo } : {}),
  }
}

// The main checkout is the parent of the shared git dir; an unreadable worktree falls back to its own path.
async function cloneOf(worktree: string) {
  try {
    const { stdout } = await runFile("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: worktree })
    const common = stdout.trim()
    if (common) return path.basename(common) === ".git" ? path.dirname(common) : common
  } catch {}
  return worktree
}

async function adoptedRecord(task: TaskFile, path: string): Promise<Worktree> {
  return {
    task: task.task,
    repo: task.repo ?? "",
    clone: await cloneOf(path),
    path,
    branch: task.branch ?? "",
    created: false,
    at: new Date().toISOString(),
  }
}

function unreadable(finding: ReconciliationFinding) {
  return finding.summary.includes("not valid JSON")
    || finding.summary.includes("not a record")
    || finding.summary.includes("could not be read")
    || finding.summary.includes("no usable task id")
}

function matchesTask(finding: ReconciliationFinding, task?: string) {
  if (!task) return true
  if (finding.task === task) return true
  if (finding.task) return false
  const escaped = task.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`\\b${escaped}\\b`).test(finding.summary)
}

function change(action: RecoveryAction, outcome: RecoveryOutcome, summary: string, finding: Partial<ReconciliationFinding> = {}): RecoveryChange {
  return {
    action: remedyOf[action],
    outcome,
    summary,
    ...(finding.task ? { task: finding.task } : {}),
    ...(finding.session ? { session: finding.session } : {}),
    ...(finding.runId ? { runId: finding.runId } : {}),
  }
}

function settled(action: RecoveryAction, task?: string) {
  const focus = task ? ` for ${task}` : ""
  switch (action) {
    case "checklist":
      return `No checklist to rebuild${focus}.`
    case "closure":
      return `No interrupted close to resume${focus}.`
    case "worktree":
      return `No worktree to reassociate${focus}.`
    case "orphan":
      return `No orphaned record to resolve${focus}.`
    case "dependency":
      return `No dependency to reconcile${focus}.`
    default: {
      const never: never = action
      return never
    }
  }
}

function failure(action: RecoveryAction) {
  switch (action) {
    case "checklist":
      return "Checklist rebuild failed."
    case "closure":
      return "Closure resume failed."
    case "worktree":
      return "Worktree reassociation failed."
    case "orphan":
      return "Orphan resolution failed."
    case "dependency":
      return "Dependency reconciliation failed."
    default: {
      const never: never = action
      return never
    }
  }
}
