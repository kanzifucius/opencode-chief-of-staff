import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { lstat, readFile, readlink } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { Store } from "./paths.ts"
import type { TaskFile } from "./task-types.ts"

const run = promisify(execFile)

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

export async function checkReviews(store: Store, task: TaskFile) {
  // Legacy verdicts without a snapshot retain their historical meaning.
  if (!task.worktree || (!task.reviewRevision && !task.standardsRevision && !task.specRevision)) return task
  const revision = await implementationRevision(store, task.worktree).catch(() => undefined)
  const changed = (saved?: string) => saved && saved !== revision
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
