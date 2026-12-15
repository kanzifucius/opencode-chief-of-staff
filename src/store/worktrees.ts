import { mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { readOptional } from "./optional.ts"
import { writeAtomic } from "./atomic.ts"
import path from "node:path"
import { ensureClone, loadAreas, type RepoPointer } from "../tools/areas.ts"
import { branchName, repoRoots, type Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { installInWorktree, installLine, type InstallResult } from "./install.ts"
import { covers, exists, git, inside, real, type Store } from "./paths.ts"
import { parseWorktreeId } from "./identifiers.ts"
import { loadTask, titleFromBrief, upsertTask } from "./tasks.ts"
import { folderPath, listTaskFolders, readIndex, worktreePath, UNBOUND_FOLDER } from "./layout.ts"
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

// Worktree records live in the task's folder: <folder>/worktrees/<task>.json.
export async function loadWorktree(store: Store, task: string): Promise<Worktree | undefined> {
  const text = await readOptional(await worktreePath(store, task))
  if (text === undefined) return undefined
  try {
    return JSON.parse(text) as Worktree
  } catch {
    return undefined
  }
}

export async function saveWorktree(store: Store, task: string, record: Worktree) {
  const folder = (await readIndex(store, task)) ?? UNBOUND_FOLDER
  await mkdir(folderPath(store, folder, "worktrees"), { recursive: true })
  await writeAtomic(folderPath(store, folder, "worktrees", `${task}.json`), JSON.stringify(record, null, 2) + "\n")
}

export async function removeWorktree(store: Store, task: string) {
  await rm(await worktreePath(store, task), { force: true })
}

export async function listWorktrees(store: Store): Promise<Worktree[]> {
  const found: Worktree[] = []
  for (const folder of await listTaskFolders(store)) {
    for (const name of await readdir(folderPath(store, folder, "worktrees")).catch(() => [] as string[])) {
      if (!name.endsWith(".json")) continue
      const text = await readOptional(folderPath(store, folder, "worktrees", name))
      if (text === undefined) continue
      try {
        found.push(JSON.parse(text) as Worktree)
      } catch (error) {
        throw new Error(`${folder}/worktrees/${name} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  return found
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

// Prefer the root that already holds the clone. An outside clone (an area path, or another root)
// gets its worktree beside it when that folder is a configured root, and under the home repo's
// first root otherwise, so the session can still find the home repo.
function placeFor(home: string, containers: string[], clone: string) {
  const holding = containers.find((root) => covers(root, clone) && root !== clone)
  if (holding) return holding
  const inHome = containers.find((root) => covers(home, root))
  if (inHome && !covers(inHome, clone)) return inHome
  return path.dirname(clone)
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
  const beside = covers(path.dirname(clone), target)
  if (!containers.some((item) => covers(item, target)) && !beside)
    throw new Error(`${target} is outside the sub-repo root (${containers.join(", ")}).`)

  const records = await listWorktrees(store)
  const before = records.find((r) => r.task === input.task)
  const taken = records.find((r) => r.task !== input.task && r.path === target)
  if (taken) throw new Error(`${target} is the worktree of ${taken.task}. One task per worktree.`)
  if (before && before.path !== target)
    throw new Error(`${input.task} already has the worktree ${before.path}. Call task_worktree_remove first to change it.`)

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
  const same = before !== undefined && before.path === at && before.branch === head
  if (!same) await saveWorktree(store, input.task, worktree)
  return { worktree, same, cloned, pointer, copyIgnored }
}

/** Write the Worktrunk copy-ignored post-start hook into every clone under the configured repo roots (and area pointers). */
export async function ensureWorktrunkCopyIgnoredAcrossRepos(cfg: Config, home: string) {
  const clones = new Set<string>()
  for (const root of await containerRoots(cfg, home).catch(() => [] as string[])) {
    if (!(await exists(root))) continue
    for (const name of await readdir(root).catch(() => [] as string[])) {
      if (name.endsWith(".wt")) continue
      const candidate = path.join(root, name)
      if (!(await exists(path.join(candidate, ".git")))) continue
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
  for (const clone of clones) await ensureWorktrunkCopyIgnoredHook(clone)
}

function backendOf(record: Worktree, _cfg?: Pick<Config, "worktreeBackend">): WorktreeBackend {
  if (record.backend === "git" || record.backend === "worktrunk") return record.backend
  // Legacy records predate backend; they were created with plain git.
  return "git"
}

async function treeOf(clone: string, ref: string) {
  return git(clone, "rev-parse", "--verify", "--quiet", `${ref}^{tree}`).catch(() => "")
}

async function historyHasTree(clone: string, ref: string, tree: string, branch: string) {
  const tip = await git(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).catch(() => "")
  if (!tip) return false
  const branchTip = await git(clone, "rev-parse", "--verify", "--quiet", `${branch}^{commit}`).catch(() => "")
  // Do not treat the task branch's own history as the landed base.
  if (branchTip && tip === branchTip) return false
  const trees = await git(clone, "log", "--format=%T", ref).catch(() => "")
  return trees.split("\n").includes(tree)
}

// True when git already counts the branch as merged, or when a squash merge left that tree on the base.
// `git branch --merged` only sees ancestor commits, so a squash-merged branch fails that check even after main is pulled.
export async function branchLanded(clone: string, branch: string, base?: string) {
  const merged = (await git(clone, "branch", "--merged").catch(() => ""))
    .split("\n")
    .map((line) => line.replace(/^[*+]?\s+/, "").trim())
    .includes(branch)
  if (merged) return true
  const branchTree = await treeOf(clone, branch)
  if (!branchTree) return false
  const refs: string[] = []
  if (base) refs.push(base)
  const origin = await git(clone, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "")
  if (origin) refs.push(origin)
  refs.push("origin/main", "origin/master", "main", "master")
  const seen = new Set<string>()
  for (const ref of refs) {
    if (seen.has(ref)) continue
    seen.add(ref)
    if (await historyHasTree(clone, ref, branchTree, branch)) return true
  }
  return false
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
    if (await exists(record.path)) {
      if (await git(record.path, "status", "--porcelain"))
        throw new Error(`${record.path} has uncommitted changes. Have them committed or discarded, then call task_worktree_remove again.`)
      const backend = backendOf(record, cfg)
      if (backend === "worktrunk") {
        const removed = await wtRemove({
          command: worktrunkCommandOf(cfg),
          clone: record.clone,
          target: record.path,
        })
        notes.push(`removed ${record.path} (via Worktrunk)`)
        const still = await git(record.clone, "rev-parse", "--verify", "--quiet", `refs/heads/${record.branch}`).then(
          () => true,
          () => false,
        )
        if (still && (await deleteLandedBranch(record.clone, record.branch, record.base, landed)))
          notes.push(`deleted the merged branch ${record.branch}`)
        else notes.push(branchNoteFromWt(record.branch, removed.branchOutcome))
      } else {
        await git(record.clone, "worktree", "remove", record.path)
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

// The worktree an [impl/*] or [review] for this task must run in. `touched` is every file in the task's size
// and complexity records, `changed` the files it expects to edit. Undefined means the task stays in the home repo.
export async function worktreeFor(cfg: Config, store: Store, task: string, touched: string[], changed: string[]) {
  const roots = await containerRoots(cfg, store.home)
  const pointers = cfg.areas ? (await loadAreas(cfg, store.home)).all : []
  const pointerDirs = await Promise.all(pointers.map(async (pointer) => ({
    name: pointer.name,
    dir: await real(path.isAbsolute(pointer.path) ? pointer.path : path.resolve(store.home, pointer.path)),
  })))
  const inScope = (file: string) =>
    roots.some((item) => inside(item, file)) || pointerDirs.some((pointer) => inside(pointer.dir, file))
  const repoOf = (file: string) => {
    const holder = roots.find((item) => inside(item, file))
    if (holder) return path.relative(holder, file).split(path.sep)[0]
    return pointerDirs.find((pointer) => inside(pointer.dir, file))?.name
  }
  const record = await loadWorktree(store, task)
  if (!record) {
    const repos = [...new Set(touched.map(repoOf).filter((name): name is string => Boolean(name)))]
    if (touched.length > 0 && repos.length === 0) return undefined
    throw new Error(
      `No worktree recorded for ${task}${repos.length ? `, which touches ${repos.join(", ")} under ${roots.join(" or ")}` : ""}. Call task_worktree with the task id and the sub-repo, then delegate again.`,
    )
  }
  if (!(await exists(path.join(record.path, ".git"))))
    throw new Error(`The worktree recorded for ${task} (${record.path}) no longer exists. Call task_worktree_remove, then task_worktree.`)
  const foreign = changed.filter((file) => inScope(file) && !inside(record.clone, file) && !inside(record.path, file))
  if (foreign.length)
    throw new Error(
      `${task} changes files outside its worktree's repository (${record.repo}): ${foreign.join(", ")}. One task per repository: split it, with a task id and a worktree for each part.`,
    )
  return record
}

const taskId = { type: "string", description: renderTemplate("tools/task-id.md") } as const

export function worktreeTool(cfg: Config, store: Store) {
  return {
    name: "task_worktree",
    description:
      renderTemplate(cfg.worktreeBackend === "worktrunk" ? "tools/worktree-worktrunk.md" : "tools/worktree-git.md")
      + renderTemplate("tools/worktree-run.md")
      + (cfg.areas && cfg.cloneMissing ? renderTemplate("tools/worktree-clone.md") : "")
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
      const { worktree, same, cloned, pointer, copyIgnored } = await bind(cfg, store, raw as Request)
      let install: InstallResult | undefined
      if (cfg.installDeps) {
        const before = cfg.tasks ? await loadTask(store, worktree.task) : undefined
        // Retry when previous install failed or was never recorded; skip a prior pass.
        if (before?.install !== "pass") {
          install = await installInWorktree({
            cwd: worktree.path,
            command: pointer?.settings?.install,
          })
        }
      }
      if (cfg.tasks) {
        await upsertTask(store, worktree.task, {
          status: "queued",
          repo: worktree.repo,
          worktree: worktree.path,
          branch: worktree.branch,
          base: worktree.base,
          baseCommit: worktree.baseCommit,
          title: await titleFromBrief(store, worktree.task),
          ...(install
            ? {
                install: install.status,
                installCommand: install.command,
                installDetail: install.detail,
              }
            : {}),
        })
      }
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

export function worktreeRemoveTool(cfg: Config, store: Store) {
  return {
    name: "task_worktree_remove",
    description: renderTemplate("tools/worktree-remove.md"),
    input: { type: "object", properties: { task: taskId }, required: ["task"], additionalProperties: false },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string }
      const notes: string[] = []
      const remove = async () => notes.push(...await unbind(cfg, store, input.task))
      if (cfg.tasks) {
        // Validate the reviewed revision under the task lock before removing its checkout.
        await upsertTask(store, input.task, async task => {
          await remove()
          const open = task?.reviewStale || (task?.complexity?.level === "high" && task.review !== "finished")
          return {
            status: open ? (task?.status ?? "in-review") : "done",
            worktree: undefined,
            branch: undefined,
          }
        })
      } else await remove()
      return { content: `${input.task}: ${notes.join("; ")}.` }
    },
  }
}
