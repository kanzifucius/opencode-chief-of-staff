import { chmod, lstat, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { readOptional } from "./optional.ts"
import { runFile } from "./exec.ts"
import { writeAtomic } from "./atomic.ts"
import path from "node:path"
import { ensureClone, loadAreas, type RepoPointer } from "../tools/areas.ts"
import { branchName, repoRoots, type Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { installInWorktree, installLine, type InstallResult } from "./install.ts"
import { covers, exists, git, inside, real, type Store } from "./paths.ts"
import { parseWorktreeId } from "./identifiers.ts"
import { branchLanded } from "./landed.ts"
import { doneWhenFromChecks, doneWhenRunnable } from "../policy/doc.ts"
import { loadTask, upsertTask } from "./tasks.ts"
import { dbGetWorktree, dbListWorktrees, dbRemoveWorktree, dbSaveWorktree } from "./task-db.ts"
import {
  branchNoteFromWt,
  ensureWorktrunkCopyIgnoredHook,
  worktrunkCommandOf,
  wtCopyIgnored,
  wtRemove,
  wtSwitch,
  type WorktreeBackend,
  type WtCopyIgnoredResult,
} from "./worktrunk.ts"

// Worktree records are rows of chief.sqlite, one per task.
export async function loadWorktree(store: Store, task: string): Promise<Worktree | undefined> {
  const db = store.peekDb()
  return db ? dbGetWorktree(db, task) : undefined
}

export async function saveWorktree(store: Store, task: string, record: Worktree) {
  dbSaveWorktree(store.openDb(), task, record)
}

export async function removeWorktree(store: Store, task: string) {
  const db = store.peekDb()
  if (db) dbRemoveWorktree(db, task)
}

export async function listWorktrees(store: Store): Promise<Worktree[]> {
  const db = store.peekDb()
  return db ? dbListWorktrees(db) : []
}

export type Worktree = {
  task: string
  repo: string
  // The sub-repo's main checkout, and this task's worktree of it.
  clone: string
  path: string
  branch: string
  // The ref the branch started from (origin/<default> after fetch, or the caller's base) and that commit.
  // task_status compares against baseCommit so a stale local main does not count as ahead.
  base?: string
  baseCommit?: string
  // True if task_worktree made it; false if it adopted one that existed.
  created: boolean
  // Which tool created this worktree. Remove/close use the matching backend.
  backend?: WorktreeBackend
  at: string
}
type Request = { task: string; repo: string; base?: string; branch?: string; path?: string }

export async function containerRoots(cfg: Config, home: string) {
  const roots = await Promise.all(repoRoots(cfg).map((root) => real(path.resolve(home, root))))
  return roots.length ? roots : [await real(path.resolve(home, "repos"))]
}

const topLevel = async (dir: string) => real(await git(dir, "rev-parse", "--show-toplevel"))
/** Refuse a branch git itself would reject (spaces, "..", a leading dash), before it reaches a git argument. */
export async function assertBranchName(cwd: string, branch: string) {
  const ok = branch.length > 0 && !branch.startsWith("-") && await git(cwd, "check-ref-format", "--branch", branch).then(() => true, () => false)
  if (!ok) throw new Error(`"${branch}" is not a valid git branch name. Change the branch or git.branchTemplate.`)
}

// The first entry of `git worktree list` is the main checkout.
const mainCheckout = async (dir: string) =>
  real((await git(dir, "worktree", "list", "--porcelain")).split("\n")[0].replace(/^worktree /, ""))

// Fetch failed. Say so and stop: branching from the local checkout would hide a stale base.
function fetchFailure(clone: string, detail: string) {
  const auth = /authenticat|credential|log.?in|unauthor|forbidden|401|403|terminal prompts disabled|could not read username|tf401/i.test(detail)
  const remote = /no such remote|does not appear to be a git repository|unable to access/i.test(detail)
  const parts = [
    `Could not fetch origin in ${clone}, so the worktree was not created.`,
    `The branch was not taken from the local checkout, which may be stale.`,
    `Git said: ${detail}`,
  ]
  if (auth)
    parts.push("git fetch needs a sign-in for this origin (Azure DevOps and other private remotes do). Sign in, then call task_worktree again.")
  else if (remote)
    parts.push("Check that this clone has an origin remote, and that git.statusBase exists on origin after fetch.")
  return parts.join(" ")
}

/** Local branch name from git.statusBase (`main` or `origin/main` → `main`). */
function statusBaseName(statusBase: string) {
  return statusBase.trim().replace(/^origin\//, "") || "main"
}

async function originDefault(clone: string) {
  const symbolic = await git(clone, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "")
  if (symbolic) return symbolic
  for (const name of ["main", "master"]) {
    const ok = await git(clone, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`).then(() => true, () => false)
    if (ok) return `origin/${name}`
  }
  throw new Error(
    `Fetched origin in ${clone}, but could not find origin/HEAD, origin/main or origin/master. Set git.statusBase to the remote branch name.`,
  )
}

async function refExists(clone: string, ref: string) {
  return git(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).then(() => true, () => false)
}

/**
 * The commit a new branch starts from. Always fetches origin first, then uses
 * origin/<git.statusBase> so worktrees never start from a stale local tip.
 * An optional base may only name that same status branch (with or without origin/).
 */
async function startPoint(clone: string, statusBase: string, explicit?: string) {
  const name = statusBaseName(statusBase)
  const preferred = `origin/${name}`
  if (explicit) {
    const wanted = statusBaseName(explicit)
    if (wanted !== name) {
      throw new Error(
        `Worktrees always start from ${preferred} (git.statusBase). Pass no base, or pass "${name}" / "${preferred}".`,
      )
    }
  }
  try {
    await git(clone, "fetch", "origin")
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(fetchFailure(clone, detail))
  }
  const ref = (await refExists(clone, preferred)) ? preferred : await originDefault(clone)
  const sha = await git(clone, "rev-parse", "--verify", `${ref}^{commit}`)
  return { ref, sha }
}

// Worktrees always live under the home repo, so OpenCode finds the home agents, skills and plugin from them.
// A clone inside a home root keeps its worktree in that root; an outside clone (an area path, or a root
// outside home) gets its worktree under the home repo's first root.
export function placeFor(home: string, containers: string[], clone: string) {
  const homed = containers.filter((root) => covers(home, root))
  const holding = homed.find((root) => covers(root, clone) && root !== clone)
  if (holding) return holding
  return homed[0] ?? path.join(home, "repos")
}

// merge-base of HEAD and origin/<statusBase>, without fetching. Undefined when it cannot be worked out.
async function adoptedBase(worktree: string, statusBase: string) {
  try {
    const preferred = `origin/${statusBaseName(statusBase)}`
    const ref = (await refExists(worktree, preferred)) ? preferred : await originDefault(worktree)
    return { ref, sha: await git(worktree, "merge-base", "HEAD", ref) }
  } catch {
    return undefined
  }
}

async function markHome(worktree: string, home: string) {
  if (covers(home, worktree)) return
  const gitdir = await git(worktree, "rev-parse", "--absolute-git-dir").catch(() => "")
  if (gitdir) await writeFile(path.join(gitdir, "chief-home"), `${home}\n`)
}

// Creates the task's worktree with `git worktree add`, or adopts an existing one, and records it.
export async function bind(cfg: Config, store: Store, input: Request) {
  const worktreeId = parseWorktreeId(input.task)
  if (!worktreeId) throw new Error(`"${input.task}" is not a task id.`)
  const containers = await containerRoots(cfg, store.home)
  const root = containers[0]
  let cloned = false
  let fromPointer = false
  let pointer: RepoPointer | undefined
  let pointerBranchTemplate = ""
  let given = path.resolve(root, input.repo)
  if (cfg.areas) {
    const ensured = await ensureClone(cfg, store, input.repo)
    cloned = ensured.cloned
    pointer = ensured.pointer ?? undefined
    fromPointer = pointer !== undefined
    pointerBranchTemplate = pointer?.settings?.branchTemplate?.trim() ?? ""
    given = ensured.path
  } else {
    for (const candidate of containers) {
      const at = path.resolve(candidate, input.repo)
      if (await exists(at)) {
        given = at
        break
      }
    }
  }
  if (!(await exists(given))) throw new Error(`No sub-repo at ${given}. Clone it under ${containers.join(" or ")} first.`)
  const top = await topLevel(given).catch(() => undefined)
  // A folder named in an area file is allowed even when it sits outside subRepoRoot.
  if (!top || (!containers.some((item) => covers(item, top)) && !fromPointer))
    throw new Error(`${given} is not a git repository of its own under ${containers.join(" or ")}.`)
  const clone = await mainCheckout(top)
  const repo = path.basename(clone)
  const branchCfg = pointerBranchTemplate ? { ...cfg, branchTemplate: pointerBranchTemplate } : cfg
  const branch = input.branch ?? branchName(branchCfg, input.task, repo)
  await assertBranchName(clone, branch)
  const place = placeFor(store.home, containers, clone)
  const wanted = input.path
    ? path.resolve(store.home, input.path)
    : path.resolve(place, cfg.worktreePath.replace("{repo}", repo).replace("{task}", input.task))
  const target = (await exists(wanted)) ? await real(wanted) : wanted
  const homeReal = await real(store.home)
  if (covers(homeReal, target) || covers(store.home, target)) {
    if (!containers.some((item) => covers(item, target)))
      throw new Error(`${target} is outside the sub-repo root (${containers.join(", ")}).`)
  } else if (await exists(target)) {
    const use = path.resolve(place, cfg.worktreePath.replace("{repo}", repo).replace("{task}", input.task))
    throw new Error(`${target} is outside the home repo, so agents and skills defined there are not found from it. Worktrees must live under the home repo: use ${use} (omit path to create it, or move the worktree with git worktree move).`)
  } else {
    throw new Error(`${target} is outside the home repo (${homeReal}). Omit path, or pick one under ${place}.`)
  }

  const records = await listWorktrees(store)
  const before = records.find((r) => r.task === input.task)
  const taken = records.find((r) => r.task !== input.task && r.path === target)
  if (taken) throw new Error(`${target} is the worktree of ${taken.task}. One task per worktree.`)
  if (before && before.path !== target)
    throw new Error(`${input.task} already has the worktree ${before.path}. Close the task with task_close, or pass worktreeOnly to task_close, before choosing another worktree.`)

  const backend: WorktreeBackend = cfg.worktreeBackend === "worktrunk" ? "worktrunk" : "git"
  let created = before?.created ?? false
  let base = before?.base
  let baseCommit = before?.baseCommit
  let copyIgnored: WtCopyIgnoredResult | undefined
  if (backend === "worktrunk") {
    // Configure every known clone so interactive `wt switch` also copies gitignored files.
    await ensureWorktrunkCopyIgnoredAcrossRepos(cfg, store.home)
  }
  if (await exists(target)) {
    const own = await topLevel(target).catch(() => undefined)
    if (own !== target) throw new Error(`${target} exists but is not the top of a git worktree.`)
    if ((await mainCheckout(target)) !== clone) throw new Error(`${target} is not a worktree of ${clone}.`)
    if (!baseCommit) {
      const found = await adoptedBase(target, cfg.statusBase)
      if (found) {
        base = found.ref
        baseCommit = found.sha
      }
    }
  } else {
    // Always fetch, then branch from origin/<statusBase> (never a stale local tip).
    const start = await startPoint(clone, cfg.statusBase, input.base)
    await mkdir(path.dirname(target), { recursive: true })
    const has = await git(clone, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).then(() => true, () => false)
    if (backend === "worktrunk") {
      const command = worktrunkCommandOf(cfg)
      await wtSwitch({
        command,
        clone,
        branch,
        path: target,
        create: !has,
        base: has ? undefined : start.ref,
      })
      // --no-hooks skips post-start; run copy-ignored so .env and caches still land.
      copyIgnored = await wtCopyIgnored({ command, worktree: target })
    } else if (has) {
      await git(clone, "worktree", "add", target, branch)
    } else {
      await git(clone, "worktree", "add", "-b", branch, target, start.ref)
    }
    base = start.ref
    baseCommit = start.sha
    created = true
  }
  const at = await real(target)
  const head = await git(at, "symbolic-ref", "--short", "-q", "HEAD").catch(() => "")
  if (!head) throw new Error(`${at} has a detached HEAD. Put it on a branch first: git -C ${at} switch -c ${branch}`)
  await markHome(at, store.home)

  const worktree: Worktree = {
    task: input.task, repo, clone, path: at, branch: head, created, backend, at: new Date().toISOString(),
    ...(base && baseCommit ? { base, baseCommit } : {}),
  }
  const same =
    before !== undefined && before.path === at && before.branch === head && (before.baseCommit !== undefined || !baseCommit)
  if (!same) await saveWorktree(store, input.task, worktree)
  // A task whose Done when is blank or not runnable takes the repo's area checks. An explicit one is kept.
  const fill = doneWhenFromChecks(pointer?.checks)
  if (fill) {
    const task = await loadTask(store, input.task)
    if (task && !doneWhenRunnable(task.doneWhen ?? "")) {
      await upsertTask(store, input.task, () => ({ doneWhen: fill }))
    }
  }
  return { worktree, same, cloned, pointer, copyIgnored }
}

/** Every clone under the configured repo roots (and area pointers), as real paths. */
export async function managedClones(cfg: Config, home: string) {
  const clones = new Set<string>()
  for (const root of await containerRoots(cfg, home).catch(() => [] as string[])) {
    if (!(await exists(root))) continue
    for (const name of await readdir(root).catch(() => [] as string[])) {
      if (name.endsWith(".wt")) continue
      const candidate = path.join(root, name)
      if (!(await stat(path.join(candidate, ".git")).then((info) => info.isDirectory(), () => false))) continue
      clones.add(await real(candidate))
    }
  }
  if (cfg.areas) {
    const areas = await loadAreas(cfg, home).catch(() => undefined)
    for (const pointer of areas?.all ?? []) {
      const dir = path.isAbsolute(pointer.path) ? pointer.path : path.resolve(home, pointer.path)
      if (!(await exists(path.join(dir, ".git")))) continue
      clones.add(await real(dir))
    }
  }
  return [...clones]
}

/** Write the Worktrunk copy-ignored post-start hook into every clone under the configured repo roots (and area pointers). */
export async function ensureWorktrunkCopyIgnoredAcrossRepos(cfg: Config, home: string) {
  for (const clone of await managedClones(cfg, home)) await ensureWorktrunkCopyIgnoredHook(clone)
}

function backendOf(record: Worktree, _cfg?: Pick<Config, "worktreeBackend">): WorktreeBackend {
  if (record.backend === "git" || record.backend === "worktrunk") return record.backend
  // Legacy records predate backend; they were created with plain git.
  return "git"
}

export { branchLanded }

// Tools such as the Go module cache leave read-only files and folders, which make removal fail.
// Symlinks are skipped so nothing outside the worktree changes.
export async function makeWritable(dir: string) {
  const info = await lstat(dir).catch(() => undefined)
  if (!info?.isDirectory()) return
  await chmod(dir, info.mode | 0o700).catch(() => undefined)
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) await makeWritable(file)
    else if (entry.isFile()) {
      const mode = (await lstat(file).catch(() => undefined))?.mode
      if (mode !== undefined && !(mode & 0o200)) await chmod(file, mode | 0o200).catch(() => undefined)
    }
  }
}


const PERMISSION = /permission denied|operation not permitted|failed to delete|read-only file system|EACCES|EPERM/i

// Files git (or wt) named as undeletable, then any entry that is still not writable. At most `limit` paths.
async function failingFiles(root: string, detail: string, limit = 8) {
  const found = new Set<string>()
  for (const match of detail.matchAll(/failed to delete '([^']+)'/g)) found.add(match[1])
  const walk = async (dir: string) => {
    if (found.size >= limit) return
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (found.size >= limit) return
      const file = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      const mode = (await lstat(file).catch(() => undefined))?.mode
      if (mode !== undefined && !(mode & 0o200)) found.add(file)
      if (entry.isDirectory()) await walk(file)
    }
  }
  if (found.size < limit) await walk(root)
  return [...found].slice(0, limit)
}

// Undefined when the clone's worktree list cannot be read, so callers never act on a guess.
async function registration(clone: string, target: string) {
  const list = await git(clone, "worktree", "list", "--porcelain").then(text => text, () => undefined)
  if (list === undefined) return undefined
  const wanted = await real(target)
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue
    if ((await real(line.slice("worktree ".length))) === wanted) return true
  }
  return false
}

const isRegistered = async (clone: string, target: string) => (await registration(clone, target)) === true

/** A created worktree folder that exists but git no longer lists for its clone (an earlier removal stopped half way). */
export async function isLeftover(record: Pick<Worktree, "path" | "clone">) {
  if (record.path === record.clone) return false
  return (await registration(record.clone, record.path)) === false
}

// `error` is set instead of a git status when the folder could not be inspected; `path` is then the folder.
export type DirtyEntry = { path: string; status: string; error?: string }

export const formatDirty = (entries: readonly DirtyEntry[]) =>
  entries.map((entry) => (entry.error ? `(could not be inspected: ${entry.error})` : `${entry.status} ${entry.path}`)).join(", ")

// Parses `git status --porcelain=v1 -z`: "XY path\0", and renames add a second "orig\0" field.
// With `treeOnly`, only the work-tree column counts (the index is a temporary copy of a branch, not the HEAD).
export function parsePorcelain(output: string, treeOnly = false): DirtyEntry[] {
  const fields = output.split("\0")
  const entries: DirtyEntry[] = []
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]
    if (field.length < 4) continue
    const code = field.slice(0, 2)
    const status = code === "??" ? "??" : (treeOnly ? code[1] : code).replace(/ /g, "")
    if (status) entries.push({ path: field.slice(3), status })
    if (code.includes("R") || code.includes("C")) i++
  }
  return entries
}

// Modified or untracked, non-ignored files in a folder git no longer lists as a worktree. Its own index is gone,
// so the folder is compared with the task branch through a temporary index of the clone (one read-tree, then one
// status). When that cannot be done the answer is one "could not be inspected" entry, so an uninspectable folder
// is never deleted.
export async function leftoverDirtyFiles(record: Pick<Worktree, "path" | "clone" | "branch">): Promise<DirtyEntry[]> {
  const dir = await mkdtemp(path.join(tmpdir(), "chief-leftover-"))
  const env = { GIT_INDEX_FILE: path.join(dir, "index") }
  const base = ["-C", record.clone, "--work-tree", record.path]
  try {
    await runFile("git", [...base, "read-tree", `refs/heads/${record.branch}`], { env })
    const { stdout } = await runFile(
      "git",
      [...base, "--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=no"],
      { env },
    )
    return parsePorcelain(stdout, true)
  } catch (error) {
    const detail = error instanceof Error ? error.message.trim().split("\n")[0] : String(error)
    return [{ path: record.path, status: "", error: detail }]
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Removes a worktree. A permission error runs chmod -R u+w on it and retries once. If it still fails, the
// worktree is left registered (never half removed) and the error names the path and the files that failed.
export async function removeWithRetry(record: Worktree, remove: () => Promise<unknown>) {
  const attempt = () => remove().then(() => undefined, (error: unknown) => error instanceof Error ? error : new Error(String(error)))
  let failure = await attempt()
  if (!failure) return
  if (PERMISSION.test(failure.message) || (await exists(record.path))) {
    await runFile("chmod", ["-R", "u+w", record.path]).catch(() => undefined)
    await makeWritable(record.path)
    failure = await attempt()
    if (!failure) return
  }
  if (!(await isRegistered(record.clone, record.path)) && (await exists(record.path)))
    await git(record.clone, "worktree", "repair", record.path).catch(() => "")
  const registered = await isRegistered(record.clone, record.path)
  const files = await failingFiles(record.path, failure.message)
  throw new Error(
    `Could not remove ${record.path}: ${failure.message.trim().split("\n")[0]}. ` +
    (files.length ? `Failing files: ${files.join(", ")}. ` : "") +
    `chmod -R u+w was tried and the removal retried once. ` +
    (registered
      ? `The worktree is still registered and the task state is unchanged; fix the permissions, then call task_close again.`
      : `Git no longer lists this worktree and the folder is left on disk; run git -C ${record.clone} worktree repair ${record.path} or delete the folder by hand, then call task_close again.`),
  )
}

async function deleteLandedBranch(clone: string, branch: string, base?: string, landed = false) {
  if (!landed && !(await branchLanded(clone, branch, base))) return false
  const soft = await git(clone, "branch", "-d", branch).then(() => true, () => false)
  if (soft) return true
  // Squash merge, or a merged pull request whose local tip has moved: ancestry still says unmerged.
  return git(clone, "branch", "-D", branch).then(() => true, () => false)
}

// Removes a worktree task_worktree created; one it adopted is only forgotten.
// Uses the backend recorded on the worktree (matching create), falling back to git for legacy records.
export async function unbind(
  cfg: Pick<Config, "worktreeBackend" | "worktrunkCommand">,
  store: Store,
  task: string,
  landed = false,
  retainRecord = false,
) {
  const record = await loadWorktree(store, task)
  if (!record) throw new Error(`No worktree recorded for ${task}.`)
  const notes: string[] = []
  if (!record.created) notes.push(`${record.path} was adopted, not created here, so it is left in place`)
  else {
    if ((await exists(record.path)) && (await isLeftover(record))) {
      // Git no longer tracks the folder (an earlier removal stopped half way). It is this task's own checkout,
      // but it may hold work nobody committed: keep it then, and say which files.
      const dirty = await leftoverDirtyFiles(record)
      if (dirty.length)
        throw new Error(
          `${record.path} is a leftover folder git no longer tracks, and it was not deleted: ${formatDirty(dirty)}. Commit or copy those files out, or delete the folder by hand, then call task_close again.`,
        )
      await runFile("chmod", ["-R", "u+w", record.path]).catch(() => undefined)
      await makeWritable(record.path)
      await rm(record.path, { recursive: true, force: true })
      await git(record.clone, "worktree", "prune").catch(() => undefined)
      notes.push(`removed the leftover folder ${record.path}, which git no longer tracked`)
    }
    if (await exists(record.path)) {
      if (await git(record.path, "status", "--porcelain"))
        throw new Error(`${record.path} has uncommitted changes. Have them committed or discarded, then call task_close with worktreeOnly again.`)
      await makeWritable(record.path)
      const backend = backendOf(record, cfg)
      if (backend === "worktrunk") {
        let removed: Awaited<ReturnType<typeof wtRemove>> | undefined
        await removeWithRetry(record, async () => {
          removed = await wtRemove({
            command: worktrunkCommandOf(cfg),
            clone: record.clone,
            target: record.path,
          })
        })
        notes.push(`removed ${record.path} (via Worktrunk)`)
        const still = await git(record.clone, "rev-parse", "--verify", "--quiet", `refs/heads/${record.branch}`).then(
          () => true,
          () => false,
        )
        if (still && (await deleteLandedBranch(record.clone, record.branch, record.base, landed)))
          notes.push(`deleted the merged branch ${record.branch}`)
        else notes.push(branchNoteFromWt(record.branch, removed?.branchOutcome))
      } else {
        await removeWithRetry(record, () => git(record.clone, "worktree", "remove", record.path))
        await git(record.clone, "worktree", "prune")
        notes.push(`removed ${record.path}`)
        const deleted = await deleteLandedBranch(record.clone, record.branch, record.base, landed)
        notes.push(deleted ? `deleted the merged branch ${record.branch}` : `kept the branch ${record.branch}: it is not merged`)
      }
    } else {
      notes.push(`worktree path ${record.path} was already gone`)
      if (backendOf(record, cfg) === "git") await git(record.clone, "worktree", "prune").catch(() => undefined)
      const deleted = await deleteLandedBranch(record.clone, record.branch, record.base, landed)
      notes.push(deleted ? `deleted the merged branch ${record.branch}` : `kept the branch ${record.branch}: it is not merged`)
    }
  }
  if (!retainRecord) await removeWorktree(store, task)
  return notes
}

// The worktree an [impl/*] or [review] for this task must run in. Without a recorded worktree the task stays in the home repo.
export async function worktreeFor(cfg: Config, store: Store, task: string) {
  void cfg
  const record = await loadWorktree(store, task)
  if (!record) return undefined
  if (!(await exists(path.join(record.path, ".git"))))
    throw new Error(`The worktree recorded for ${task} (${record.path}) no longer exists. Call task_close with worktreeOnly, then task_worktree.`)
  return record
}

const taskId = { type: "string", description: renderTemplate("tools/task-id.md") } as const

export function worktreeTool(cfg: Config, store: Store) {
  return {
    name: "task_worktree",
    description:
      renderTemplate(cfg.worktreeBackend === "worktrunk" ? "tools/worktree-worktrunk.md" : "tools/worktree-git.md")
      + renderTemplate("tools/worktree-run.md")
      + (cfg.areas ? renderTemplate("tools/worktree-clone.md") : "")
      + (cfg.installDeps ? renderTemplate("tools/worktree-install.md") : ""),
    input: {
      type: "object",
      properties: {
        task: taskId,
        repo: { type: "string", description: renderTemplate("tools/worktree-repo.md", { roots: repoRoots(cfg).join(" or ") }) },
        base: { type: "string", description: renderTemplate("tools/worktree-base.md") },
        branch: { type: "string", description: renderTemplate("tools/worktree-branch.md", { branch: (cfg.branchTemplate.trim() || cfg.branch).replaceAll("{task}", "<task>").replaceAll("{wi}", "<work item>").replaceAll("{repo}", "<repo>") }) },
        path: { type: "string", description: renderTemplate("tools/worktree-path.md") },
      },
      required: ["task", "repo"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const wanted = String((raw as Request).task ?? "").trim()
      if (wanted && !(await loadTask(store, wanted))) {
        throw new Error(`${wanted} is not a task. Open it with task_open first; every task belongs to a session.`)
      }
      const { worktree, same, cloned, pointer, copyIgnored } = await bind(cfg, store, raw as Request)
      let install: InstallResult | undefined
      if (cfg.installDeps) {
        const before = await loadTask(store, worktree.task)
        // Retry when previous install failed or was never recorded; skip a prior pass.
        if (before?.install !== "pass") {
          install = await installInWorktree({
            cwd: worktree.path,
            command: pointer?.settings?.install,
          })
        }
      }
      await upsertTask(store, worktree.task, {
        status: "queued",
        repo: worktree.repo,
        worktree: worktree.path,
        branch: worktree.branch,
        base: worktree.base,
        baseCommit: worktree.baseCommit,
        ...(install
          ? {
              install: install.status,
              installCommand: install.command,
              installDetail: install.detail,
            }
          : {}),
      })
      const outside = inside(store.home, worktree.path)
        ? ""
        : "\nThis worktree is outside the home repo: agents and skills defined only in the home repo are not found from there."
      const clonedNote = cloned ? `\nCloned ${worktree.repo} from its area pointer into ${worktree.clone}.` : ""
      const started = !same && worktree.created && worktree.base ? `\nStarted from ${worktree.base}.` : ""
      const installNote = install
        ? `\n${installLine(install)}${install.status === "fail" ? " [impl/*] and [review] will be refused until install passes. Fix the command, then call task_worktree again." : ""}`
        : ""
      const copyNote = copyIgnored
        ? copyIgnored.ok
          ? "\nCopied gitignored files from the primary worktree (Worktrunk copy-ignored)."
          : `\nWorktrunk copy-ignored did not finish: ${copyIgnored.detail ?? "unknown error"}.`
        : ""
      return {
        content: `Worktree: ${worktree.path} on branch ${worktree.branch} (${worktree.created ? "created" : "adopted"}).${started}\n${same ? "Already recorded" : "Recorded"}. Every [impl/*] and [review] for ${worktree.task} will run inside it.${clonedNote}${copyNote}${installNote}${outside}`,
      }
    },
  }
}

// Removes the task's worktree and keeps the task open. task_close reaches this with worktreeOnly.
export async function removeTaskWorktree(cfg: Config, store: Store, task: string) {
  const notes: string[] = []
  // Validate the reviewed revision under the task lock before removing its checkout.
  await upsertTask(store, task, async record => {
    notes.push(...await unbind(cfg, store, task))
    const open = record?.reviewStale || record?.review !== "finished"
    return {
      status: open ? (record?.status ?? "in-review") : "done",
      worktree: undefined,
      branch: undefined,
    }
  })
  return `${task}: ${notes.join("; ")}.`
}
