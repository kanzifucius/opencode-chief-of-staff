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

import { parseTask, renderTask } from "./task-codec.ts";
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

export {
  parseBlockedBy,
  parseStoredSeams,
  renderSeams,
  taskSnapshot,
} from "./task-codec.ts";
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
  const text = await readOptional(await taskPath(store, task));
  return text === undefined
    ? undefined
    : checkReviews(store, parseTask(task, text));
}

export async function taskForSession(store: Store, sessionID: string) {
  const files = await listTasks(store);
  return files.find((file) => file.session === sessionID);
}

// Walks every task folder. The folders are the source of truth; the index only speeds up single reads.
export async function listTasks(store: Store) {
  const files: TaskFile[] = [];
  for (const folder of await listTaskFolders(store)) {
    const names = await listOptional(folderPath(store, folder, "tasks"));
    const loaded = await Promise.all(
      names
        .filter((name) => name.endsWith(".md"))
        .map(async (name) => {
          const task = name.slice(0, -3);
          const text = await readOptional(
            folderPath(store, folder, "tasks", name),
          );
          return text === undefined
            ? undefined
            : checkReviews(store, parseTask(task, text));
        }),
    );
    files.push(
      ...loaded.filter((file): file is TaskFile => file !== undefined),
    );
  }
  return files.sort((a, b) => a.task.localeCompare(b.task));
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

export async function saveTask(store: Store, file: TaskFile) {
  return withTaskLock(store, file.task, async () =>
    persistTask(store, file, await loadTask(store, file.task)),
  );
}

// Writes the task into its session's folder (or the unbound folder). A new task gets its index entry
// first, so a crash between the two leaves an entry that points at nothing, which readers treat as missing.
// A task whose doc binding moved is moved to the new folder before the write.
async function persistTask(
  store: Store,
  file: TaskFile,
  before?: TaskFile,
  event?: EventContext,
) {
  const folder = await folderForDoc(store, file.sessionKey);
  const current = await readIndex(store, file.task);
  if (!current) await writeIndex(store, file.task, folder);
  else if (current !== folder) await moveTaskFiles(store, file.task, folder);
  await mkdir(folderPath(store, folder, "tasks"), { recursive: true });
  const next = { ...file, updated: new Date().toISOString() };
  await writeAtomic(
    folderPath(store, folder, "tasks", `${file.task}.md`),
    renderTask(next),
  );
  await recordChanges(store, before, next, event);
  return next;
}

// Derive dependent fields under the lock. Hooks can write this same task again.
export async function upsertTask(
  store: Store,
  task: string,
  change:
    | TaskPatch
    | ((current: TaskFile | undefined) => TaskPatch | Promise<TaskPatch>),
  options: TaskWriteOptions = {},
) {
  const { existing, next } = await withTaskLock(store, task, async () => {
    const existing = await loadTask(store, task);
    const patch =
      typeof change === "function" ? await change(existing) : change;
    const next = await persistTask(
      store,
      applyTaskPatch(task, existing, patch),
      existing,
      options.event,
    );
    return { existing, next };
  });
  if (!options.skipChecklistSync && checklistFieldsChanged(existing, next)) {
    for (const hook of writeHooks) await hook(store, next, existing, options);
  }
  return next;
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
