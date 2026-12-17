import { createHash } from "node:crypto"
import { lstat, readFile, readlink } from "node:fs/promises"
import path from "node:path"
import type { Store } from "./paths.ts"
import type { TaskFile } from "./task-types.ts"
import { exists, git } from "./paths.ts"
import { branchGoneOrLanded } from "./landed.ts"
import { dbGetWorktree } from "./task-db.ts"

import { runFile as run } from "./exec.ts"

// Keep the index untouched. NUL-delimited names preserve whitespace and newlines.
export async function implementationRevision(store: Store, cwd: string) {
  const state = path.relative(cwd, store.file())
  const paths = ["--", "."]
  if (state && !state.startsWith(`..${path.sep}`) && state !== "..") paths.push(`:(exclude,literal)${state}`)
  const git = async (...args: string[]) => (await run("git", args, {
    cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024,
  })).stdout
  const diff = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--binary", "--no-renames"]
  const [head, staged, dirty, others] = await Promise.all([
    git("rev-parse", "HEAD"), git(...diff, "--cached", ...paths), git(...diff, ...paths),
    git("ls-files", "-z", "--others", "--exclude-standard", ...paths),
  ])
  const hash = createHash("sha256")
  const add = (data: Buffer) => hash.update(`${data.length}:`).update(data)
  add(staged)
  add(dirty)
  for (const name of others.toString().split("\0").filter(Boolean)) {
    const file = path.join(cwd, name)
    const stat = await lstat(file)
    add(Buffer.from(name))
    hash.update(`${stat.mode & 0o170111}:`)
    if (stat.isSymbolicLink()) add(await readlink(file, { encoding: "buffer" }))
    else if (stat.isFile()) add(await readFile(file))
    else throw new Error(`Cannot fingerprint ${name}`)
  }
  return `${head.toString().trim()}:${hash.digest("hex")}`
}

/**
 * Recompute review staleness against the worktree. This is the only place review state shells out to git.
 * A stale review is recorded on the row and stays stale until a new review run stamps a new revision, so
 * the stored value answers every later read (including the per-tool-call gates) with no git call.
 */
export async function checkReviews(store: Store, task: TaskFile) {
  if (task.reviewStale) return task
  // Legacy verdicts without a snapshot retain their historical meaning.
  if (!task.worktree || (!task.reviewRevision && !task.standardsRevision && !task.specRevision)) return task
  if (await landedWithoutWorktree(store, task)) return task
  const revision = await implementationRevision(store, task.worktree).catch(() => undefined)
  // Keyed on the reviewed commit: a worktree recreated on the same branch at that commit is still the reviewed work.
  const headCommit = (revision || await exists(task.worktree)) ? undefined : await branchHead(store, task)
  const changed = (saved?: string) => saved && (revision ? saved !== revision : !headCommit || saved.split(":")[0] !== headCommit)
  if (changed(task.standardsRevision) && task.reviewStandards !== "running") task.reviewStandards = "stale"
  if (changed(task.specRevision) && task.reviewSpec !== "running") task.reviewSpec = "stale"
  if (changed(task.reviewRevision) || task.reviewStandards === "stale" || task.reviewSpec === "stale") {
    task.review = undefined
    task.reviewStale = true
    task.findings = undefined
    if (task.status === "done") task.status = "in-review"
    task.assurance = "in-review"
  }
  return task
}

// Once the branch is merged, the worktree is often removed. That is not a change to the reviewed work.
async function landedWithoutWorktree(store: Store, task: TaskFile) {
  if (!task.worktree || await exists(task.worktree)) return false
  const db = store.peekDb()
  const record = db && dbGetWorktree(db, task.task)
  if (!record) return false
  return branchGoneOrLanded(record.clone, record.branch, record.base)
}

// The branch head in the clone, for a task whose worktree folder is gone (removed, or not yet recreated).
async function branchHead(store: Store, task: TaskFile) {
  const db = store.peekDb()
  const record = db && dbGetWorktree(db, task.task)
  if (!record) return undefined
  return git(record.clone, "rev-parse", "--verify", "--quiet", `refs/heads/${record.branch}^{commit}`).catch(() => undefined)
}
