import { mkdir } from "node:fs/promises"
import path from "node:path"
import { ensureClone } from "./areas.ts"
import type { Config } from "./config.ts"
import { exists, git, inside, isTaskId, real, type Store } from "./state.ts"
import { titleFromBrief, upsertTask } from "./tasks.ts"

export type Worktree = {
  task: string
  repo: string
  // The sub-repo's main checkout, and this task's worktree of it.
  clone: string
  path: string
  branch: string
  // True if task_worktree made it; false if it adopted one that existed.
  created: boolean
  at: string
}
type Request = { task: string; repo: string; base?: string; branch?: string; path?: string }

export const subRepoRoot = (cfg: Config, home: string) => real(path.resolve(home, cfg.subRepoRoot))
const topLevel = async (dir: string) => real(await git(dir, "rev-parse", "--show-toplevel"))
// The first entry of `git worktree list` is the main checkout.
const mainCheckout = async (dir: string) =>
  real((await git(dir, "worktree", "list", "--porcelain")).split("\n")[0].replace(/^worktree /, ""))

// Creates the task's worktree with `git worktree add`, or adopts an existing one, and records it.
export async function bind(cfg: Config, store: Store, input: Request) {
  if (!isTaskId(input.task)) throw new Error(`"${input.task}" is not a task id.`)
  const root = await subRepoRoot(cfg, store.home)
  let cloned = false
  let given = path.resolve(root, input.repo)
  if (cfg.areas) {
    const ensured = await ensureClone(cfg, store, input.repo)
    cloned = ensured.cloned
    given = ensured.path
  }
  if (!(await exists(given))) throw new Error(`No sub-repo at ${given}. Clone it under ${root} first.`)
  const top = await topLevel(given).catch(() => undefined)
  if (!top || !inside(root, top)) throw new Error(`${given} is not a git repository of its own under ${root}.`)
  const clone = await mainCheckout(top)
  const repo = path.basename(clone)
  const branch = input.branch ?? cfg.branch.replace("{task}", input.task)
  const wanted = input.path
    ? path.resolve(store.home, input.path)
    : path.resolve(root, cfg.worktreePath.replace("{repo}", repo).replace("{task}", input.task))
  const target = (await exists(wanted)) ? await real(wanted) : wanted
  if (!inside(root, target)) throw new Error(`${target} is outside the sub-repo root ${root}.`)

  const records = await store.all<Worktree>("worktrees")
  const before = records.find((r) => r.task === input.task)
  const taken = records.find((r) => r.task !== input.task && r.path === target)
  if (taken) throw new Error(`${target} is the worktree of ${taken.task}. One task per worktree.`)
  if (before && before.path !== target)
    throw new Error(`${input.task} already has the worktree ${before.path}. Call task_worktree_remove first to change it.`)

  let created = before?.created ?? false
  if (await exists(target)) {
    const own = await topLevel(target).catch(() => undefined)
    if (own !== target) throw new Error(`${target} exists but is not the top of a git worktree.`)
    if ((await mainCheckout(target)) !== clone) throw new Error(`${target} is not a worktree of ${clone}.`)
  } else {
    await mkdir(path.dirname(target), { recursive: true })
    const has = await git(clone, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).then(() => true, () => false)
    if (has) await git(clone, "worktree", "add", target, branch)
    else await git(clone, "worktree", "add", "-b", branch, target, input.base ?? "HEAD")
    created = true
  }
  const at = await real(target)
  const head = await git(at, "symbolic-ref", "--short", "-q", "HEAD").catch(() => "")
  if (!head) throw new Error(`${at} has a detached HEAD. Put it on a branch first: git -C ${at} switch -c ${branch}`)

  const worktree: Worktree = { task: input.task, repo, clone, path: at, branch: head, created, at: new Date().toISOString() }
  const same = before !== undefined && before.path === at && before.branch === head
  if (!same) {
    await store.save("worktrees", input.task, worktree)
    await store.record({ event: "worktree", task: input.task, repo, path: at, branch: head, created, cloned })
  }
  return { worktree, same, cloned }
}

// Removes a worktree task_worktree created; one it adopted is only forgotten.
export async function unbind(store: Store, task: string) {
  const record = await store.load<Worktree>("worktrees", task)
  if (!record) throw new Error(`No worktree recorded for ${task}.`)
  const notes: string[] = []
  if (!record.created) notes.push(`${record.path} was adopted, not created here, so it is left in place`)
  else {
    if (await exists(record.path)) {
      if (await git(record.path, "status", "--porcelain"))
        throw new Error(`${record.path} has uncommitted changes. Have them committed or discarded, then call task_worktree_remove again.`)
      await git(record.clone, "worktree", "remove", record.path)
    }
    await git(record.clone, "worktree", "prune")
    notes.push(`removed ${record.path}`)
    const deleted = await git(record.clone, "branch", "-d", record.branch).then(() => true, () => false)
    notes.push(deleted ? `deleted the merged branch ${record.branch}` : `kept the branch ${record.branch}: it is not merged`)
  }
  await store.remove("worktrees", task)
  await store.record({ event: "worktree-removed", task, path: record.path, branch: record.branch })
  return notes
}

// The worktree an [impl/*] or [review] for this task must run in. `touched` is every file in the task's size
// and complexity records, `changed` the files it expects to edit. Undefined means the task stays in the home repo.
export async function worktreeFor(cfg: Config, store: Store, task: string, touched: string[], changed: string[]) {
  const root = await subRepoRoot(cfg, store.home)
  const record = await store.load<Worktree>("worktrees", task)
  if (!record) {
    const repos = [...new Set(touched.filter((p) => inside(root, p)).map((p) => path.relative(root, p).split(path.sep)[0]))]
    if (touched.length > 0 && repos.length === 0) return undefined
    throw new Error(
      `No worktree recorded for ${task}${repos.length ? `, which touches ${repos.join(", ")} under ${root}` : ""}. Call task_worktree with the task id and the sub-repo, then delegate again.`,
    )
  }
  if (!(await exists(path.join(record.path, ".git"))))
    throw new Error(`The worktree recorded for ${task} (${record.path}) no longer exists. Call task_worktree_remove, then task_worktree.`)
  const foreign = changed.filter((p) => inside(root, p) && !inside(record.clone, p) && !inside(record.path, p))
  if (foreign.length)
    throw new Error(
      `${task} changes files outside its worktree's repository (${record.repo}): ${foreign.join(", ")}. One task per repository: split it, with a task id and a worktree for each part.`,
    )
  return record
}

const taskId = { type: "string", description: "Task id, for example T-12" } as const

export function worktreeTool(cfg: Config, store: Store) {
  return {
    name: "task_worktree",
    description:
      "Give a task its own worktree of a sub-repo (created with git worktree add), or adopt one that exists, and record it. Every [impl/*] and [review] for the task then runs with its session inside that worktree, so the sub-repo's AGENTS.md and skills are loaded. Call it once per task, before delegating."
      + (cfg.areas && cfg.cloneMissing
        ? " If the clone is missing, it is cloned from the repo's recorded area pointer URL only (never from an arbitrary URL)."
        : ""),
    input: {
      type: "object",
      properties: {
        task: taskId,
        repo: { type: "string", description: `Name of the sub-repo's clone under ${cfg.subRepoRoot}/, for example payments-api` },
        base: { type: "string", description: "Commit or branch the new branch starts from. Defaults to the clone's HEAD." },
        branch: { type: "string", description: `Branch name. Defaults to ${cfg.branch.replace("{task}", "<task>")}.` },
        path: { type: "string", description: "An existing worktree to adopt, or where to create the new one. Leave out for the default place." },
      },
      required: ["task", "repo"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const { worktree, same, cloned } = await bind(cfg, store, raw as Request)
      if (cfg.tasks) {
        await upsertTask(store, worktree.task, {
          status: "queued",
          repo: worktree.repo,
          worktree: worktree.path,
          branch: worktree.branch,
          title: await titleFromBrief(store, worktree.task),
        })
      }
      const outside = inside(store.home, worktree.path)
        ? ""
        : "\nThis worktree is outside the home repo: agents and skills defined only in the home repo are not found from there."
      const clonedNote = cloned ? `\nCloned ${worktree.repo} from its area pointer into ${worktree.clone}.` : ""
      return {
        content: `Worktree: ${worktree.path} on branch ${worktree.branch} (${worktree.created ? "created" : "adopted"}).\n${same ? "Already recorded" : "Recorded"}. Every [impl/*] and [review] for ${worktree.task} will run inside it.${clonedNote}${outside}`,
      }
    },
  }
}

export function worktreeRemoveTool(cfg: Config, store: Store) {
  return {
    name: "task_worktree_remove",
    description:
      "Remove a task's worktree once its branch is merged or dropped. Refuses if the worktree has uncommitted changes. Deletes the branch only if it is merged.",
    input: { type: "object", properties: { task: taskId }, required: ["task"], additionalProperties: false },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string }
      const notes = await unbind(store, input.task)
      if (cfg.tasks) await upsertTask(store, input.task, { status: "done", worktree: undefined, branch: undefined })
      return { content: `${input.task}: ${notes.join("; ")}.` }
    },
  }
}
