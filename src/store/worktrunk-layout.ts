import path from "node:path"
import { branchName, type Config } from "../config/resolve.ts"
import { exists, git, real } from "./paths.ts"
import { containerRoots, managedClones, placeFor } from "./worktrees.ts"

export type LayoutDrift = {
  clone: string
  path: string
  branch?: string
  /** Where the plugin layout would put it; `<task>` stands in for the unknown task id. */
  expected: string
  /** The `[projects."<id>"]` block for the user config, when the layout can be expressed as a template. */
  snippet?: string
  fix: string
}

const posix = (value: string) => value.split(path.sep).join("/")
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The one place that turns `paths.worktree` into a Worktrunk `worktree-path` template.
 * Worktrunk only knows the branch, so `{task}` can be written as `{{ branch | sanitize }}` only when
 * the branch name is the task id. With any other branch template this returns undefined.
 */
export function worktrunkPathTemplate(cfg: Config, clone: string, place: string) {
  const repo = path.basename(clone)
  if (branchName(cfg, "PROBE", repo) !== "PROBE") return undefined
  const rel = posix(path.relative(clone, place)) || "."
  const pattern = cfg.worktreePath
    .replaceAll("{repo}", "{{ repo }}")
    .replaceAll("{task}", "{{ branch | sanitize }}")
  return `{{ repo_path }}/${rel}/${pattern}`
}

async function projectId(clone: string) {
  const url = await git(clone, "remote", "get-url", "origin").catch(() => "")
  const id = url
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/:(?!\d+\/)/, "/")
    .replace(/\.git$/, "")
  return id || "<host/owner/repo>"
}

async function listed(clone: string) {
  const out = await git(clone, "worktree", "list", "--porcelain").catch(() => "")
  const trees: { path: string; branch?: string; skip: boolean }[] = []
  for (const block of out.split(/\n\s*\n/)) {
    const lines = block.split("\n")
    const at = lines.find((line) => line.startsWith("worktree "))?.slice(9)
    if (!at) continue
    trees.push({
      path: at,
      branch: lines.find((line) => line.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, ""),
      skip: trees.length === 0 || lines.includes("bare") || lines.some((line) => line.startsWith("prunable")),
    })
  }
  return trees.filter((tree) => !tree.skip)
}

/** Worktrees of managed clones that sit off the `paths.worktree` layout. Read-only. */
export async function worktreeLayoutDrift(cfg: Config, home: string): Promise<LayoutDrift[]> {
  if (cfg.worktreeBackend !== "worktrunk") return []
  const containers = await containerRoots(cfg, home).catch(() => [] as string[])
  const drift: LayoutDrift[] = []
  for (const clone of await managedClones(cfg, home)) {
    const repo = path.basename(clone)
    const base = placeFor(home, containers, clone)
    const place = (await exists(base)) ? await real(base) : base
    const shape = cfg.worktreePath.replaceAll("{repo}", repo)
    const matcher = new RegExp(`^${escape(posix(place))}/${escape(shape).replace("\\{task\\}", "[^/]+")}$`)
    const template = worktrunkPathTemplate(cfg, clone, place)
    for (const tree of await listed(clone)) {
      if (matcher.test(posix(tree.path))) continue
      const id = template ? await projectId(clone) : ""
      drift.push({
        clone,
        path: tree.path,
        branch: tree.branch,
        expected: path.join(place, shape.replace("{task}", "<task>")),
        snippet: template ? `[projects."${id}"]\nworktree-path = ${JSON.stringify(template)}` : undefined,
        fix: `wt -C ${clone} step relocate`,
      })
    }
  }
  return drift
}

export function renderLayoutDrift(drift: LayoutDrift) {
  const lines = [
    `Worktree ${drift.path}${drift.branch ? ` (${drift.branch})` : ""} is off the plugin layout; expected ${drift.expected}. `
    + `Fix: run \`${drift.fix}\`${drift.snippet ? ", and paste this into your Worktrunk user config so new ones land there:" : "."}`,
  ]
  if (drift.snippet) lines.push(...drift.snippet.split("\n").map((line) => `    ${line}`))
  else lines.push("    (paths.worktree cannot be written as a Worktrunk template with this branch template, so only the plugin places worktrees correctly.)")
  return lines.join("\n")
}
