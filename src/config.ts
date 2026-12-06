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
  // /chief-init: create state/, wiki/, repos/ gitignore entries and AGENTS.md pointers.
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

  // Context load. Heavy (more tokens than this): a scout must write a context file before any [impl/*].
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
  subRepoRoot: "repos",
  // Where task_worktree puts a new worktree, relative to subRepoRoot, and the branch it creates.
  worktreePath: "{repo}.wt/{task}",
  branch: "task/{task}",
  // The home repo. Leave empty to detect it: the directory above subRepoRoot that holds the OpenCode config.
  home: "",
  // The reply cap written into each child's prompt.
  replyLines: 10,
  // Branch each worktree is compared to by task_status.
  statusBase: "main",
  // Directory of area files relative to the home repo (each file holds repo pointer lines).
  areaRoot: "areas",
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
