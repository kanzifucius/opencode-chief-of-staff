import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

export const PACKAGE = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")) as { name: string; version: string; repository: { url: string } }

// Defaults. Override any of them with plugin options in opencode.jsonc.
export const DEFAULTS = {
  // Parts. Routing by label is always on; switch the others off to use less.
  // task_size, and the rule that a heavy task is gathered before it is implemented.
  sizing: true,
  // task_complexity, and the correction of [impl/*] labels to the recorded level.
  complexity: true,
  // An [impl/*] or [review] needs state/briefs/<id>.md; the child is told where to write its report.
  briefs: true,
  // task_worktree, and the move of each [impl/*] and [review] child into its task's worktree.
  worktrees: true,
  // Registers the chief, scout, worker and reviewer agents.
  agents: true,
  // How `git push` is handled: "deny" refuses it, "ask" prompts the user, "allow" lets it through.
  // The older `denyPush: false` option still maps to "allow".
  push: "deny" as "deny" | "ask" | "allow",
  // Writes state/tasks/<id>.md whenever a task's worktree, session or status changes.
  tasks: true,
  // task_status: refresh each task's status from git (and from its report).
  status: true,
  // /chief-init: create state/, wiki/ and repos/ gitignore entries, then ask whether default_agent, AGENTS.md and the agent files are local or global.
  init: true,
  // Area files and repo pointers (progressive disclosure). Powers repo_index and clone-if-missing.
  areas: true,
  // When task_worktree finds no clone, clone from the repo's recorded pointer URL only.
  cloneMissing: true,
  // Shows what the plugin is doing on the tool the agent called: a live title while it runs,
  // and the routing, move and finish lines on the subagent result.
  narrate: true,

  // Ordered preferences per tier. The first entry that exists in the live model list wins.
  // Entry 1 is the alias from opencode.jsonc; the rest are fallbacks for when policy removes it.
  tiers: {
    cheap: [
      "github-copilot/tier-cheap",
      "github-copilot/gpt-6-luna",
      "github-copilot/gpt-5.6-luna",
      "github-copilot/claude-haiku-4.5",
      "github-copilot/tier-mid#low",
    ],
    wide: [
      "github-copilot/tier-wide",
      "github-copilot/gpt-5.6-luna",
      "github-copilot/claude-haiku-5.5",
      "github-copilot/gpt-6.1-terra",
      "github-copilot/tier-mid",
    ],
    mid: [
      "github-copilot/tier-mid",
      "github-copilot/claude-sonnet-5",
      "github-copilot/gpt-6.1-terra",
      "github-copilot/gpt-5.3-codex",
    ],
    strong: [
      "github-copilot/tier-strong#high",
      "github-copilot/gpt-6.2-sol#high",
      "github-copilot/gpt-6.1-sol#high",
      "github-copilot/tier-mid#high",
      "github-copilot/gpt-5.3-codex#high",
    ],
  } as Record<string, string[]>,
  maxStrongPerSession: 3,

  // Context load. Heavy (more tokens than this): the chief sends a scout, which replies instead of writing a file.
  lightMaxTokens: 30_000,
  // Deep (this many repos or more): that gathering runs on the mid tier.
  deepMinRepos: 3,
  // Set to false to let a task rated low skip the size record.
  lowNeedsSize: true,

  // Complexity, from the rubric answers. High: the cause is unknown, a design choice is open,
  // or the change spans this many directories.
  highMinDirs: 3,
  // Low: none of those, and at most this many files change. Otherwise normal.
  lowMaxFiles: 2,

  // Where the sub-repo clones and their worktrees live, relative to the home repo (or absolute).
  // A list allows more than one folder, for example ["repos", "../kanzi"].
  subRepoRoot: "repos" as string | string[],
  // Where task_worktree puts a new worktree, relative to the root that holds the clone.
  worktreePath: "{repo}.wt/{task}",
  // Branch made for a new worktree when branchTemplate is empty. {task} is the task id.
  branch: "task/{task}",
  // Branch pattern when set, for example "feat/{wi}-{task}". {task} is the task id, {wi} its trailing number, {repo} the clone name.
  // An empty string keeps `branch`. A branch passed to task_worktree still wins.
  branchTemplate: "",
  // The home repo. Leave empty to detect it: the directory above a sub-repo root that holds the OpenCode config.
  home: "",
  // Long-lived notes. /chief-init uses this path and does not create wiki/ when it already exists.
  wikiPath: "wiki",
  // The reply cap written into each child's prompt.
  replyLines: 10,
  // Fallback branch task_status compares with when a task record has no stored base.
  statusBase: "main",
  // Directory of area files relative to the home repo (each file holds repo pointer lines).
  areaRoot: "areas",
  // How to read a repo pointer line. Empty uses the dash form (name — what it is — path — clone URL — hint).
  // "loose" also accepts "name path url", "name: path url" and table rows.
  // A template such as "{name} | {path} | {clone}" reads that shape, so existing area files need no rewrite.
  pointerFormat: "" as string | string[],
}
export type Config = typeof DEFAULTS

export function resolveConfig(options: Record<string, unknown> | undefined): Config {
  const raw = (options ?? {}) as Partial<Config> & { denyPush?: boolean; askPush?: boolean }
  const given = { ...raw }
  // Legacy flags: denyPush / askPush still work. An explicit `push` wins.
  if (given.push === undefined) {
    if (raw.askPush === true) given.push = "ask"
    else if (raw.denyPush === false) given.push = "allow"
    else if (raw.denyPush === true) given.push = "deny"
  }
  delete (given as { denyPush?: boolean }).denyPush
  delete (given as { askPush?: boolean }).askPush
  return { ...DEFAULTS, ...given, tiers: { ...DEFAULTS.tiers, ...given.tiers } }
}

// Every folder that may hold clones. A single string stays one entry.
export function repoRoots(cfg: Config): string[] {
  const value = cfg.subRepoRoot
  const list = Array.isArray(value) ? value : [value]
  return [...new Set(list.map((root) => root.trim()).filter(Boolean))]
}

// The branch task_worktree creates, unless the caller passes one.
// {wi} is the trailing number in the task id (T-12 -> 12), or the whole id when it has none.
export function branchName(cfg: Config, task: string, repo = "") {
  const template = cfg.branchTemplate.trim() || cfg.branch
  const wi = /(?:^|[^0-9])(\d+)$/.exec(task)?.[1] ?? task
  return template.replaceAll("{task}", task).replaceAll("{wi}", wi).replaceAll("{repo}", repo)
}
