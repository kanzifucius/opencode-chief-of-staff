import { recordChanges, type EventContext } from "./events.ts";
import { checkReviews } from "./revision.ts";
import { listTaskHistory } from "./history.ts";
import { listOptional, readOptional } from "./optional.ts";
import { mkdir } from "node:fs/promises";
import { writeAtomic } from "./atomic.ts";
import path from "node:path";
import { exists, git, type Store } from "./paths.ts";
import {
  folderForDoc,
  folderPath,
  listTaskFolders,
  moveTaskFiles,
  readIndex,
  reportPath,
  taskPath,
  writeIndex,
} from "./layout.ts";
import { loadWorktree, type Worktree } from "./worktrees.ts";

import { renderTask, viewBody } from "./task-codec.ts";
import { dbDeleteTask, dbGetTask, dbInsertTask, dbListTasks, dbUpdateTask, normalizeTask } from "./task-db.ts";
import {
  applyTaskPatch,
  checklistFieldsChanged,
  refusalFor,
  resolveDependencies,
  statusFromReport,
  type GitFacts,
  type TaskFile,
  type TaskPatch,
  type TaskStatus,
} from "./task-domain.ts";

export { renderSeams } from "./task-codec.ts";
export { taskSnapshot } from "./task-db.ts";
export {
  applyTaskPatch,
  blockedByCycle,
  displayModel,
  formatSeams,
  isFindings,
  isPrLabel,
  isStakes,
  missingAdvice,
  parseSeamsInput,
  reportClaim,
  seamsEmpty,
  statusAfterRun,
  statusLine,
  type Findings,
  type GitFacts,
  type NamedSeam,
  type PrStatus,
  type Seams,
  type Stakes,
  type TaskFile,
  type TaskPatch,
  type TaskStatus,
} from "./task-domain.ts";

export async function dependencyIndex(
  store: Store,
  files: readonly TaskFile[],
) {
  return resolveDependencies(files, await listTaskHistory(store));
}

/** Refusal text when `task` still has an open blocker. Undefined when the task is ready or missing. */
export async function frontierRefusal(store: Store, task: string) {
  const files = await listTasks(store);
  const file = files.find((item) => item.task === task);
  if (!file) return undefined;
  return refusalFor(files, file, await dependencyIndex(store, files));
}

export async function loadTask(store: Store, task: string) {
  const db = store.peekDb();
  const row = db && dbGetTask(db, task);
  if (!row) return undefined;
  const checked = await checkReviews(store, structuredClone(row.file));
  if (!checked.reviewStale || row.file.reviewStale) return checked;
  // Record the stale result once so stored reads see it without another git call.
  return upsertTask(store, task, () => ({}));
}

export async function taskForSession(store: Store, sessionID: string) {
  const files = await listTasks(store);
  return files.find((file) => file.session === sessionID);
}

// Every task row as stored. Review staleness is recorded when a task is loaded or written, so this
// never spawns git, however many tasks there are.
export async function listTasks(store: Store) {
  const db = store.peekDb();
  return db ? dbListTasks(db) : [];
}

// A record that was never real work: no session, worktree, PR, report or brief fields.
// Older lookups left these behind (queued, with only agent and model). task_open always sets title, doneWhen and ac.
export async function isOrphanTask(store: Store, file: TaskFile) {
  if (
    file.sessionKey ||
    file.session ||
    file.worktree ||
    file.prUrl ||
    (file.title && file.title !== file.task) ||
    file.doneWhen ||
    file.ac
  )
    return false;
  if (file.status !== "queued") return false;
  if (await readOptional(await reportPath(store, file.task))) return false;
  return !(await loadWorktree(store, file.task));
}

export async function listOrphanTasks(store: Store) {
  const files = await listTasks(store);
  const flags = await Promise.all(
    files.map((file) => isOrphanTask(store, file)),
  );
  return files.filter((_, index) => flags[index]);
}

export type TaskWriteOptions = {
  event?: EventContext;
  /** Skip regenerating the bound session checklist (used by checklist sync itself). */
  skipChecklistSync?: boolean;
};

export type TaskWriteHook = (
  store: Store,
  file: TaskFile,
  before: TaskFile | undefined,
  options: TaskWriteOptions,
) => Promise<void>;

const writeHooks: TaskWriteHook[] = [];

/** Register a post-write hook (e.g. regenerate the session checklist). */
export function onTaskWrite(hook: TaskWriteHook) {
  writeHooks.push(hook);
}

// One lock per task id, independent of which session folder holds the file, so a rebind cannot split the lock.
export async function withTaskLock<T>(
  store: Store,
  task: string,
  write: () => Promise<T>,
) {
  return store.withLock(`task:${task}`, "task", write);
}

/** Replace a task row. A lost race against another writer retries from the fresh row. */
export async function saveTask(store: Store, file: TaskFile) {
  return upsertTask(store, file.task, () => file as TaskPatch);
}

// Writes the markdown view of the stored row into the task's session folder (or the unbound folder).
// A task whose doc binding moved is moved to the new folder first. The view is never read back for state.
async function writeView(store: Store, task: string) {
  const db = store.openDb();
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = dbGetTask(db, task);
    if (!row) return;
    const folder = await folderForDoc(store, row.file.sessionKey);
    const current = await readIndex(store, task);
    if (!current) await writeIndex(store, task, folder);
    else if (current !== folder) await moveTaskFiles(store, task, folder);
    await mkdir(folderPath(store, folder, "tasks"), { recursive: true });
    const target = folderPath(store, folder, "tasks", `${task}.md`);
    const body = viewBody(await readOptional(target));
    await writeAtomic(target, renderTask(row.file, body));
    if (dbGetTask(db, task)?.rev === row.rev) return;
  }
}

// Derive dependent fields from the current row, then write only if no one else moved it first.
// The derive step may be async; a lost race re-runs it against the fresh row.
export async function upsertTask(
  store: Store,
  task: string,
  change:
    | TaskPatch
    | ((current: TaskFile | undefined) => TaskPatch | Promise<TaskPatch>),
  options: TaskWriteOptions = {},
) {
  const db = store.openDb();
  for (let attempt = 0; attempt < 50; attempt++) {
    const row = dbGetTask(db, task);
    const existing = row ? await checkReviews(store, structuredClone(row.file)) : undefined;
    const patch =
      typeof change === "function" ? await change(existing) : change;
    const next = normalizeTask(applyTaskPatch(task, existing, patch));
    const saved = row ? dbUpdateTask(db, next, row.rev) : dbInsertTask(db, next);
    if (!saved) continue;
    await writeView(store, task);
    await recordChanges(store, row?.file, next, options.event);
    if (!options.skipChecklistSync && checklistFieldsChanged(row?.file, next)) {
      for (const hook of writeHooks) await hook(store, next, row?.file, options);
    }
    return next;
  }
  throw new Error(`${task} kept changing while it was being updated. Try again.`);
}

/** Remove the task row and its worktree row. The caller removes the markdown view and reports. */
export function deleteTaskRows(store: Store, task: string) {
  const db = store.peekDb();
  if (db) dbDeleteTask(db, task);
}

// Reads git facts for one recorded worktree. Used by task_status and by the task-file writer.
// `override` is an explicit task_status base. Otherwise compare with the commit the task started from.
export async function factsFor(
  store: Store,
  record: Worktree,
  override?: string,
  fallback = "main",
): Promise<GitFacts> {
  const stored = !override && (record.baseCommit || record.base);
  const chosen = override || record.baseCommit || record.base || fallback;
  const present = await exists(path.join(record.path, ".git"));
  if (!present) {
    return {
      task: record.task,
      repo: record.repo,
      worktree: record.path,
      branch: record.branch,
      exists: false,
      dirty: false,
      ahead: 0,
      behind: 0,
      base: chosen,
      lastCommitAgeHours: undefined,
      head: undefined,
    };
  }
  const dirty = Boolean(
    await git(record.path, "status", "--porcelain").catch(() => "x"),
  );
  const head = await git(record.path, "rev-parse", "--short", "HEAD").catch(
    () => undefined,
  );
  const branch = await git(
    record.path,
    "symbolic-ref",
    "--short",
    "-q",
    "HEAD",
  ).catch(() => record.branch);
  let ahead = 0;
  let behind = 0;
  // A stored commit is used as itself. A branch name such as main is the local branch, which may be stale.
  const baseRef = stored
    ? chosen
    : await git(
        record.clone,
        "rev-parse",
        "--verify",
        `refs/heads/${chosen}`,
      ).then(
        () => chosen,
        () => chosen,
      );
  const counts = await git(
    record.path,
    "rev-list",
    "--left-right",
    "--count",
    `${baseRef}...HEAD`,
  ).catch(() => "0\t0");
  const [behindText, aheadText] = counts.split(/\s+/);
  behind = Number(behindText) || 0;
  ahead = Number(aheadText) || 0;
  const stamp = await git(record.path, "log", "-1", "--format=%ct").catch(
    () => "",
  );
  const lastCommitAgeHours = stamp
    ? Math.max(0, Math.round((Date.now() / 1000 - Number(stamp)) / 3600))
    : undefined;
  return {
    task: record.task,
    repo: record.repo,
    worktree: record.path,
    branch,
    exists: true,
    dirty,
    ahead,
    behind,
    base: baseRef,
    lastCommitAgeHours,
    head,
  };
}

// Maps git facts and the optional report into a status. The report's last status line wins when present.
export async function statusFrom(
  store: Store,
  facts: GitFacts,
  current?: TaskFile,
  requireReview = false,
): Promise<TaskStatus> {
  if (!facts.exists) return "queued";
  const report =
    (await readOptional(await reportPath(store, facts.task))) ?? "";
  return statusFromReport(facts, report, current, requireReview);
}
