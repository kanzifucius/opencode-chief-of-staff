import type { TaskRow } from "./board.ts";

export type DiffScope = "branch" | "working";

export type FileChange = {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
  status: "added" | "deleted" | "modified";
  more?: boolean;
};

export type TaskChanges = {
  task: string;
  title: string;
  repo: string;
  worktree: string;
  base: string;
  files: FileChange[];
  additions: number;
  deletions: number;
  error?: string;
};

export type RepoChanges = {
  repo: string;
  tasks: TaskChanges[];
  files: number;
  additions: number;
  deletions: number;
};

export type SessionChanges = {
  scope: DiffScope;
  repos: RepoChanges[];
  files: number;
  additions: number;
  deletions: number;
};

export type DiffInput = {
  location: { directory: string };
  mode: DiffScope;
  base?: string;
  untracked: "files";
};

export type DiffClient = {
  vcs: { diff: (input: DiffInput) => Promise<unknown> };
};

// Tasks without a start commit compare against the remote default branch.
export const FALLBACK_BASE = "origin/main";

function filesOf(output: unknown): FileChange[] {
  const data = Array.isArray(output)
    ? output
    : (output as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(data)) return [];
  return data.map((item) => {
    const entry = item as Partial<FileChange>;
    return {
      file: String(entry.file ?? ""),
      patch: String(entry.patch ?? ""),
      additions: Number(entry.additions ?? 0),
      deletions: Number(entry.deletions ?? 0),
      status: entry.status ?? "modified",
      ...(entry.more ? { more: true } : {}),
    };
  });
}

function sum(files: readonly FileChange[], key: "additions" | "deletions") {
  return files.reduce((total, file) => total + file[key], 0);
}

export function diffableRows(rows: readonly TaskRow[], includeDone = false) {
  return rows.filter(
    (row) => row.worktreePath && (includeDone || row.status !== "done"),
  );
}

export type LoadOptions = {
  includeDone?: boolean;
  // The session's own directory. Shown as a group only when its working tree has changes.
  own?: string;
};

export const OWN_REPO = "session directory";

async function loadOwnChanges(
  client: DiffClient,
  directory: string,
): Promise<TaskChanges | undefined> {
  try {
    const output = await client.vcs.diff({
      location: { directory },
      mode: "working",
      untracked: "files",
    });
    const files = filesOf(output).sort((a, b) => a.file.localeCompare(b.file));
    if (!files.length) return undefined;
    return {
      task: "working tree",
      title: "",
      repo: OWN_REPO,
      worktree: directory,
      base: "HEAD",
      files,
      additions: sum(files, "additions"),
      deletions: sum(files, "deletions"),
    };
  } catch {
    return undefined;
  }
}

export async function loadTaskChanges(
  client: DiffClient,
  row: TaskRow,
  scope: DiffScope,
): Promise<TaskChanges> {
  const base = row.baseCommit ?? FALLBACK_BASE;
  const head = {
    task: row.task,
    title: row.title,
    repo: row.repo || "unknown",
    worktree: row.worktreePath ?? "",
    base,
  };
  try {
    const output = await client.vcs.diff({
      location: { directory: head.worktree },
      mode: scope,
      ...(scope === "branch" ? { base } : {}),
      untracked: "files",
    });
    const files = filesOf(output).sort((a, b) => a.file.localeCompare(b.file));
    return {
      ...head,
      files,
      additions: sum(files, "additions"),
      deletions: sum(files, "deletions"),
    };
  } catch (error) {
    const message =
      row.status === "done"
        ? "worktree or branch is gone"
        : error instanceof Error
          ? error.message
          : String(error);
    return { ...head, files: [], additions: 0, deletions: 0, error: message };
  }
}

// One diff call per task worktree, in parallel. A failing worktree becomes an error note, not a failure.
export async function loadSessionChanges(
  client: DiffClient,
  rows: readonly TaskRow[],
  scope: DiffScope,
  options: LoadOptions = {},
): Promise<SessionChanges> {
  const tasks = await Promise.all(
    diffableRows(rows, options.includeDone).map((row) =>
      loadTaskChanges(client, row, scope),
    ),
  );
  const own = options.own
    ? await loadOwnChanges(client, options.own)
    : undefined;
  if (own) tasks.push(own);
  const byRepo = new Map<string, TaskChanges[]>();
  for (const task of tasks)
    byRepo.set(task.repo, [...(byRepo.get(task.repo) ?? []), task]);
  const repos: RepoChanges[] = [...byRepo.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([repo, list]) => ({
      repo,
      tasks: list.sort((a, b) => a.task.localeCompare(b.task)),
      files: list.reduce((total, task) => total + task.files.length, 0),
      additions: list.reduce((total, task) => total + task.additions, 0),
      deletions: list.reduce((total, task) => total + task.deletions, 0),
    }));
  return {
    scope,
    repos,
    files: repos.reduce((total, repo) => total + repo.files, 0),
    additions: repos.reduce((total, repo) => total + repo.additions, 0),
    deletions: repos.reduce((total, repo) => total + repo.deletions, 0),
  };
}

export type ChangeLine =
  | { kind: "repo"; repo: RepoChanges }
  | { kind: "task"; task: TaskChanges }
  | { kind: "file"; task: TaskChanges; file: FileChange };

// Flat, ordered rows for the tree: repo, then its tasks, then each task's files.
export function changeLines(changes: SessionChanges): ChangeLine[] {
  const lines: ChangeLine[] = [];
  for (const repo of changes.repos) {
    lines.push({ kind: "repo", repo });
    for (const task of repo.tasks) {
      lines.push({ kind: "task", task });
      for (const file of task.files) lines.push({ kind: "file", task, file });
    }
  }
  return lines;
}

export function countLabel(additions: number, deletions: number) {
  return `+${additions} −${deletions}`;
}

export function taskName(task: TaskChanges) {
  return task.title && task.title !== task.task
    ? `${task.task} ${task.title}`
    : task.task;
}

export function fileMark(status: FileChange["status"]) {
  return status === "added" ? "A" : status === "deleted" ? "D" : "M";
}

const FILETYPES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  json: "json",
  jsonc: "json",
  md: "markdown",
  py: "python",
  go: "go",
  rs: "rust",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  tf: "hcl",
  hcl: "hcl",
  css: "css",
  html: "html",
  sql: "sql",
  java: "java",
  cs: "c_sharp",
};

// Syntax highlighting language for a changed file, from its extension. Undefined shows plain text.
export function filetypeFor(file: string) {
  const name = file.split("/").pop() ?? file;
  if (name === "Dockerfile") return "dockerfile";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? FILETYPES[name.slice(dot + 1).toLowerCase()] : undefined;
}

export function lineLabel(line: ChangeLine) {
  if (line.kind === "repo")
    return `${line.repo.repo}  ${countLabel(line.repo.additions, line.repo.deletions)}`;
  if (line.kind === "task") {
    const { task } = line;
    const name = taskName(task);
    if (task.error) return `  ${name}  ! ${task.error}`;
    if (!task.files.length) return `  ${name}  no changes`;
    return `  ${name}  ${countLabel(task.additions, task.deletions)}`;
  }
  return `    ${fileMark(line.file.status)} ${line.file.file}  ${countLabel(line.file.additions, line.file.deletions)}`;
}

export function fileIndexes(lines: readonly ChangeLine[]) {
  return lines.flatMap((line, index) => (line.kind === "file" ? [index] : []));
}

// Steps the cursor between file rows, skipping repo and task headings. Returns -1 when there are no files.
export function moveFile(
  lines: readonly ChangeLine[],
  current: number,
  step: 1 | -1,
) {
  const files = fileIndexes(lines);
  if (!files.length) return -1;
  const at = files.indexOf(current);
  if (at === -1) return step === 1 ? files[0]! : files[files.length - 1]!;
  return files[Math.min(files.length - 1, Math.max(0, at + step))]!;
}

export function nextScope(scope: DiffScope): DiffScope {
  return scope === "branch" ? "working" : "branch";
}

// Per-task counts for the sidebar and board, keyed by task id.
export function countsByTask(changes: SessionChanges) {
  const counts: Record<
    string,
    { additions: number; deletions: number; files: number }
  > = {};
  for (const repo of changes.repos)
    for (const task of repo.tasks)
      counts[task.task] = {
        additions: task.additions,
        deletions: task.deletions,
        files: task.files.length,
      };
  return counts;
}
