import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { KEY_FLAT_DEFAULTS, KEY_FLAT_FIELDS } from "./keys.ts"
import { parseStrictActual, parseStrictTiers, type StrictActual, type StrictTiers } from "./model-cert.ts"
import {
  assertProfileConfig,
  DEFAULT_PROFILES,
  parseProfileOrder,
  parseProfiles,
  parseRouting,
  type ProfileMap,
} from "./profiles.ts"
import type { WorktreeBackend } from "./worktrunk.ts"

export const PACKAGE = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")) as { name: string; version: string; repository: { url: string } }

export type StoredRule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }
export type StoredPermissions = {
  source: "detected" | "strict" | "kept"
  ecosystems: string[]
  commands: { build: string[]; test: string[]; lint: string[] }
  roles: Partial<Record<"chief" | "scout" | "worker" | "reviewer" | "pr-creator", StoredRule[]>>
}

export const SIDEBAR_SECTIONS = ["brief", "tasks", "agents", "trees", "spend", "attention"] as const
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number]

// Defaults. Override any of them with plugin options in opencode.jsonc.
export const DEFAULTS = {
  // Parts. Routing by label is always on; switch the others off to use less.
  // task_size, and the rule that a heavy task is gathered before it is implemented.
  sizing: true,
  // task_complexity, and the correction of [impl/*] labels to the recorded level.
  complexity: true,
  // An [impl/*] or [review] needs Goal/Scope/Done when from the session brief task entry (or a legacy briefs/<id>.md until migrated).
  briefs: true,
  // When true, task_open from a chief session refuses until the session brief grill is confirmed or skipped.
  // Off by default. Needs features.briefs. Set only with features.grill.
  grill: false,
  // task_worktree, and the move of each [impl/*] and [review] child into its task's worktree.
  worktrees: true,
  // Registers the chief, scout, worker and reviewer agents.
  agents: true,
  // How `git push` is handled: "deny" refuses it, "ask" prompts the user, "allow" lets it through.
  // The older `denyPush: false` option still maps to "allow". Agent shells stay on this setting;
  // task_pr uses `prPush` instead so workers cannot push while the PR tool can.
  push: "deny" as "deny" | "ask" | "allow",
  // How task_worktree creates and removes trees: plain `git worktree` or the Worktrunk (`wt`) CLI.
  // Grouped as git.worktrees. Never silently falls back when "worktrunk" is set but wt is missing.
  worktreeBackend: "git" as WorktreeBackend,
  // Optional path or command for the Worktrunk binary when worktreeBackend is "worktrunk". Empty → "wt".
  worktrunkCommand: "",
  // How task_pr may push: "ask" (default) prompts once, "allow" pushes without a prompt, "deny" refuses.
  // Independent of `push` so global agent push can stay denied.
  prPush: "ask" as "deny" | "ask" | "allow",
  // When true (default), task_pr creates a draft pull request unless the caller passes ready.
  prDraft: true,
  // When true, the default PR body may include a Closes line. Off by default.
  prCloses: false,
  // When true, register the built-in pr-creator agent and default `[pr]` → pr-creator (mid, worktree).
  // User `delegate.pr` entries still win when set.
  prCreator: true,
  // Writes <stateDir>/tasks/<id>.md whenever a task's worktree, session or status changes.
  tasks: true,
  // task_status: refresh each task's status from git (and from its report).
  status: true,
  // /chief-init: create the state folder, wiki/ and repos/ gitignore entries, then ask whether default_agent, AGENTS.md and the agent files are local or global.
  init: true,
  // Area files and repo pointers (progressive disclosure). Powers repo_index and clone-if-missing.
  areas: true,
  // When task_worktree finds no clone, clone from the repo's recorded pointer URL only.
  cloneMissing: true,
  // Shows what the plugin is doing on the tool the agent called: a live title while it runs,
  // and the routing, move and finish lines on the subagent result.
  narrate: true,
  // After task_worktree succeeds, run a dependency install in the worktree before the first [impl/*].
  // Off by default: installs need network and can be long. Prefer per-repo settings.install; else lockfile detection.
  installDeps: false,
  // When complexity is low and stakes are low, the chief skips the worker and implements in the worktree itself.
  // Requires features.complexity. Lifts the chief's blanket product-edit deny; the router refuses [impl/*] for those tasks.
  chiefSelfImpl: true,
  reviewAxes: false,
  // When true, a high [impl] needs seams on the task, and high close needs a Red: line in the report.
  seams: false,
  // When true, a second task on a session brief needs a spec file with at least one seam.
  // Off by default. Needs features.briefs. Set only with features.spec.
  spec: false,
  // When true, an open design choice refuses [impl/*] until task_prototype records a verdict.
  prototype: false,
  // When true, [impl/*], [review], and chief self-impl refuse while a blockedBy id is still open.
  frontier: false,
  // When true, a task opened with kind: bug refuses [impl/*] until Done when has failed once.
  bugLoop: false,
  // On chief/worker idle, if the bound task is still running (or a review still in-review),
  // inject a short steer to finish the next gated step or mark needs-decision/blocked.
  continuation: true,
  // How many idle steers to inject before marking needs-decision. 0 means mark on the first idle.
  continuationRetries: 2,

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
    // Optional preferred models for [review]. Empty keeps the strong tier.
    // Point this at a different provider/family when you want an independent second look.
    review: [] as string[],
  } as Record<string, string[]>,
  // Strong-tier delegations allowed per chief session. 0 means unlimited.
  maxStrongPerSession: 0,
  // When true (default), record the model from experimental.model.resolve / model.request on bound children.
  // Missing or silent hooks fall back to assistant messages and the session selection. Set false to skip the hooks.
  liveCapture: true,
  // How to react when requested vs actual model diverge after alias normalisation.
  // "off" records only; "flag" marks needs-decision; "refuse" also blocks further routed work on that task.
  // Default refuse: opt out with "flag" or "off" for the older soft behaviour.
  strictActual: "refuse" as StrictActual,
  // Startup when a required tier (cheap/wide/mid/strong) has no live models: "off" warns; "refuse" aborts setup.
  // Skips refuse when the live list is empty or none of the tier providers appear yet (still loading).
  // Route time already fails closed once every entry in that tier's list is missing.
  // Default refuse: opt out with "off" for the older soft behaviour.
  strictTiers: "refuse" as StrictTiers,
  // "profile" pins scout, worker and reviewer models from models.profiles. "tiers" is the explicit opt-in to the label table.
  routing: "profile" as "tiers" | "profile",
  // Starting profile when models.routing is "profile". The person sets this; the chief does not switch it per task.
  profile: "balanced",
  // Order used after a failed verify. The next implement or escalate moves one step along this list.
  profileOrder: ["economy", "balanced", "careful"] as string[],
  // Named combinations of chief, scout, worker and reviewer models. Used when models.profiles is omitted.
  profiles: DEFAULT_PROFILES,
  // Written by /chief-init after the person accepts. Absent keeps today's agentSpecs rules.
  permissions: undefined as StoredPermissions | undefined,
  // Soft per-task USD budget. 0 means off. When a task's cumulative cost exceeds this,
  // further [impl/high] and [escalate] are refused unless the description includes budget-ok.
  taskBudgetUsd: 0,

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
  // Working state (tasks, briefs, reports, worktrees), relative to the home repo.
  // Empty means auto: keep using "state" when that folder already exists (legacy installs), otherwise ".chief".
  // Set explicitly to force a path. /chief-init creates it and adds it to .gitignore.
  stateDir: "",
  // Long-lived notes. /chief-init uses this path and does not create wiki/ when it already exists.
  wikiPath: "wiki",
  // When true, task_close folds Done when and a short outcome into wikiPath/closed-tasks.md.
  // Set false to skip that line and only apply the gates, remove the worktree and delete per-task state.
  closeWikiLine: true,
  closeRetro: false,
  // Hard line budget for wiki/maps/<repo>.md written by repo_map after scout "[map] <repo>".
  mapMaxLines: 300,
  // The reply cap written into each child's prompt, and the line budget the context hook
  // uses when trimming prior assistant text on a bound child's outgoing request.
  replyLines: 10,
  // Per-command timeout for task_verify (Done when: checks in the worktree).
  verifyTimeoutMs: 120_000,
  // Fallback branch task_status compares with when a task record has no stored base.
  statusBase: "main",
  // Directory of area files relative to the home repo. Each file is YAML front matter (repos list) plus prose.
  areaRoot: "areas",

  // Stable bindings from a class label to a user agent id. Keys may include brackets (`[pr]` or `pr`).
  // A string value is the agent id. An object may set `work` (move into the task worktree like impl/review),
  // an optional `tier`, and an optional pinned `model` (when set, it beats tier and the agent model).
  delegate: {} as Record<string, string | DelegateOption>,
  // Explicit allowlist for the `[agent/<name>]` pass-through label. Empty means none unless discovery fills it.
  allowAgents: [] as string[],
  // When true, `ctx.agent.list()` adds eligible user agents (mode subagent|all, not hidden, not built-in)
  // to the pass-through allowlist and to the chief prompt table. Permissions stay per-id; never `subagent *`.
  discoverAgents: true,

  // TUI: append a chief strip to home.footer.status (open / decide / spend).
  sidebarFooterStatus: true,
  // TUI: register sidebar.content with the session dashboard.
  sidebar: true,
  // When true, the sidebar checklist prefers tasks bound to the active chief session brief.
  sidebarSessionOnly: true,
  // Optional allowlist of sidebar blocks. Empty means all: brief, tasks, agents, trees, spend, attention.
  sidebarSections: [] as SidebarSection[],

  // TUI keybinds (keys.*). Empty or "none" disables that binding. Sidebar binds only apply while the
  // sidebar content is focused; board binds apply in the kanban dialog at dialog priority.
  ...KEY_FLAT_DEFAULTS,
}

// A map entry: agent id, optional worktree move, optional tier, optional pinned model.
// Precedence at route time: explicit model > tier > agent model.
export type DelegateOption = { agent: string; work?: boolean; tier?: string; model?: string }
export type DelegateEntry = { agent: string; work: boolean; tier?: string; model?: string }
// Key defaults are literals in DEFAULTS. Resolved binds are any configured string.
type ConfigKeys = { [K in keyof typeof KEY_FLAT_DEFAULTS]: string }
export type Config = Omit<typeof DEFAULTS, keyof ConfigKeys> & ConfigKeys

const BUILTIN_AGENTS = new Set(["chief", "scout", "worker", "reviewer", "pr-creator"])
const TIER_NAMES = new Set(["cheap", "wide", "mid", "strong", "review"])

// Public nested groups → flat internal field names. Internal Config stays flat.
const GROUP_FIELDS: Record<string, Record<string, keyof Config>> = {
  features: {
    sizing: "sizing",
    complexity: "complexity",
    briefs: "briefs",
    grill: "grill",
    worktrees: "worktrees",
    tasks: "tasks",
    status: "status",
    init: "init",
    areas: "areas",
    cloneMissing: "cloneMissing",
    narrate: "narrate",
    continuation: "continuation",
    continuationRetries: "continuationRetries",
    installDeps: "installDeps",
    chiefSelfImpl: "chiefSelfImpl",
    reviewAxes: "reviewAxes",
    seams: "seams",
    spec: "spec",
    prototype: "prototype",
    frontier: "frontier",
    bugLoop: "bugLoop",
    registerAgents: "agents",
  },
  models: {
    tiers: "tiers",
    maxStrongPerSession: "maxStrongPerSession",
    liveCapture: "liveCapture",
    strictActual: "strictActual",
    strictTiers: "strictTiers",
    routing: "routing",
    profile: "profile",
    profileOrder: "profileOrder",
    profiles: "profiles",
  },
  agents: {
    map: "delegate",
    allow: "allowAgents",
    discover: "discoverAgents",
    prCreator: "prCreator",
  },
  git: {
    push: "push",
    statusBase: "statusBase",
    worktrees: "worktreeBackend",
    worktrunk: "worktrunkCommand",
  },
  pr: {
    push: "prPush",
    draft: "prDraft",
    closes: "prCloses",
  },
  budget: {
    taskUsd: "taskBudgetUsd",
  },
  paths: {
    home: "home",
    stateDir: "stateDir",
    wiki: "wikiPath",
    areas: "areaRoot",
    repos: "subRepoRoot",
    worktree: "worktreePath",
    branch: "branch",
    branchTemplate: "branchTemplate",
  },
  sizing: {
    lightMaxTokens: "lightMaxTokens",
    deepMinRepos: "deepMinRepos",
    lowNeedsSize: "lowNeedsSize",
  },
  complexity: {
    highMinDirs: "highMinDirs",
    lowMaxFiles: "lowMaxFiles",
  },
  verify: {
    timeoutMs: "verifyTimeoutMs",
  },
  close: {
    wikiLine: "closeWikiLine",
    retro: "closeRetro",
  },
  context: {
    replyLines: "replyLines",
    mapMaxLines: "mapMaxLines",
  },
  sidebar: {
    enabled: "sidebar",
    footerStatus: "sidebarFooterStatus",
    sessionOnly: "sidebarSessionOnly",
    sections: "sidebarSections",
  },
  keys: { ...KEY_FLAT_FIELDS },
}

// Flat keys that have a preferred grouped path (for deprecation warnings).
const FLAT_TO_GROUPED: Record<string, string> = {
  sizing: "features.sizing",
  complexity: "features.complexity",
  briefs: "features.briefs",
  worktrees: "features.worktrees",
  tasks: "features.tasks",
  status: "features.status",
  init: "features.init",
  areas: "features.areas",
  cloneMissing: "features.cloneMissing",
  narrate: "features.narrate",
  continuation: "features.continuation",
  continuationRetries: "features.continuationRetries",
  installDeps: "features.installDeps",
  chiefSelfImpl: "features.chiefSelfImpl",
  agents: "features.registerAgents",
  tiers: "models.tiers",
  maxStrongPerSession: "models.maxStrongPerSession",
  liveCapture: "models.liveCapture",
  strictActual: "models.strictActual",
  strictTiers: "models.strictTiers",
  delegate: "agents.map",
  allowAgents: "agents.allow",
  discoverAgents: "agents.discover",
  prCreator: "agents.prCreator",
  push: "git.push",
  statusBase: "git.statusBase",
  worktreeBackend: "git.worktrees",
  worktrunkCommand: "git.worktrunk",
  prPush: "pr.push",
  prDraft: "pr.draft",
  prCloses: "pr.closes",
  taskBudgetUsd: "budget.taskUsd",
  home: "paths.home",
  stateDir: "paths.stateDir",
  wikiPath: "paths.wiki",
  areaRoot: "paths.areas",
  subRepoRoot: "paths.repos",
  worktreePath: "paths.worktree",
  branch: "paths.branch",
  branchTemplate: "paths.branchTemplate",
  lightMaxTokens: "sizing.lightMaxTokens",
  deepMinRepos: "sizing.deepMinRepos",
  lowNeedsSize: "sizing.lowNeedsSize",
  highMinDirs: "complexity.highMinDirs",
  lowMaxFiles: "complexity.lowMaxFiles",
  verifyTimeoutMs: "verify.timeoutMs",
  closeWikiLine: "close.wikiLine",
  replyLines: "context.replyLines",
  mapMaxLines: "context.mapMaxLines",
  sidebar: "sidebar.enabled",
  sidebarFooterStatus: "sidebar.footerStatus",
  sidebarSessionOnly: "sidebar.sessionOnly",
  sidebarSections: "sidebar.sections",
  keyBoard: "keys.board",
  keySidebarUp: "keys.sidebarUp",
  keySidebarDown: "keys.sidebarDown",
  keySidebarOpen: "keys.sidebarOpen",
  keySidebarBoard: "keys.sidebarBoard",
  keySidebarJump: "keys.sidebarJump",
  keySidebarRefresh: "keys.sidebarRefresh",
  keyBoardLeft: "keys.boardLeft",
  keyBoardRight: "keys.boardRight",
  keyBoardUp: "keys.boardUp",
  keyBoardDown: "keys.boardDown",
  keyBoardOpen: "keys.boardOpen",
  keyBoardInstall: "keys.boardInstall",
  keyBoardDismiss: "keys.boardDismiss",
}

const GROUP_NAMES = new Set(Object.keys(GROUP_FIELDS))
// New flags accept the grouped name only. A top-level key is ignored.
const GROUPED_ONLY = new Set(["closeRetro", "frontier", "grill", "spec", "routing", "profile", "profileOrder", "profiles"])

// One warning per deprecated / ignored key per process (startup).
const emittedDeprecations = new Set<string>()

export function resetConfigDeprecationWarnings() {
  emittedDeprecations.clear()
}

export type ResolveConfigOptions = {
  // Defaults to console.warn. Tests may capture warnings here.
  warn?: (message: string) => void
}

function emitDeprecation(key: string, message: string, warn: (message: string) => void) {
  if (emittedDeprecations.has(key)) return
  emittedDeprecations.add(key)
  warn(`opencode-chief-of-staff: ${message}`)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

// Flatten grouped public options and legacy flat aliases into the internal field bag.
// Grouped keys win over flat aliases when both set the same field.
export function flattenOptions(
  options: Record<string, unknown> | undefined,
  warn: (message: string) => void = console.warn,
): Record<string, unknown> {
  const raw = options ?? {}
  const fromFlat = new Set<string>()
  const fromGroup = new Set<string>()
  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(raw)) {
    if (key === "denyPush" || key === "askPush") continue
    // Group names that also exist as flat fields (`sizing`, `agents`, `sidebar`, …):
    // an object is the nested group; a non-object is the legacy flat value.
    if (GROUP_NAMES.has(key) && isPlainObject(value)) continue
    // Unknown top-level keys (other than groups) are ignored quietly — same as before.
    // New switches are grouped only. A flat key is not a legacy alias.
    if (GROUPED_ONLY.has(key)) continue
    if (!(key in DEFAULTS) && !(key in FLAT_TO_GROUPED)) continue
    out[key] = value
    fromFlat.add(key)
  }

  // Legacy push flags: only when flat/group push was not set.
  if (!("push" in out)) {
    if (raw.askPush === true) out.push = "ask"
    else if (raw.denyPush === false) out.push = "allow"
    else if (raw.denyPush === true) out.push = "deny"
    if ("push" in out) fromFlat.add("push")
  }
  if ("denyPush" in raw || "askPush" in raw) {
    emitDeprecation(
      "denyPush/askPush",
      'options "denyPush" / "askPush" are deprecated; use "git.push" (or flat "push").',
      warn,
    )
  }

  for (const [group, fields] of Object.entries(GROUP_FIELDS)) {
    const block = raw[group]
    if (!isPlainObject(block)) continue
    for (const [nested, flatKey] of Object.entries(fields)) {
      if (!(nested in block)) continue
      if (fromFlat.has(flatKey) && !fromGroup.has(flatKey)) {
        emitDeprecation(
          `ignore:${flatKey}`,
          `option "${flatKey}" was ignored because "${group}.${nested}" is set. Prefer "${group}.${nested}".`,
          warn,
        )
      }
      out[flatKey] = block[nested]
      fromGroup.add(flatKey)
      fromFlat.delete(flatKey)
    }
  }

  for (const key of fromFlat) {
    const preferred = FLAT_TO_GROUPED[key]
    if (!preferred) continue
    emitDeprecation(
      key,
      `option "${key}" is deprecated; use "${preferred}" (see README migration).`,
      warn,
    )
  }

  return out
}

// Feature switches and path strings from JSONC/grouped options: null / wrong type → default.
// Without this, `paths.areas: null` (or similar) reaches agentSpecs `.replace` and aborts setup
// before `/chief-init` is registered.
function boolFlag(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback
  return Boolean(value)
}

function stringPath(value: unknown, fallback: string): string {
  if (typeof value === "string") return value
  return fallback
}

function subRepoRootOf(value: unknown): Config["subRepoRoot"] {
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value.map((item) => String(item))
  return DEFAULTS.subRepoRoot
}

export function resolveConfig(
  options: Record<string, unknown> | undefined,
  resolveOptions: ResolveConfigOptions = {},
): Config {
  const warn = resolveOptions.warn ?? console.warn
  const given = flattenOptions(options, warn) as Partial<Config>
  const allowAgents = Array.isArray(given.allowAgents)
    ? [...new Set(given.allowAgents.map((id) => String(id).trim()).filter(Boolean))]
    : DEFAULTS.allowAgents
  const retriesRaw = given.continuationRetries
  const continuationRetries =
    retriesRaw === undefined || retriesRaw === null || Number.isNaN(Number(retriesRaw))
      ? DEFAULTS.continuationRetries
      : Math.max(0, Math.floor(Number(retriesRaw)))
  const sidebarSections = parseSidebarSections(given.sidebarSections)
  const prCreator = boolFlag(given.prCreator, DEFAULTS.prCreator)
  const delegate = mergePrDelegate(
    (given.delegate as Config["delegate"] | undefined) ?? DEFAULTS.delegate,
    prCreator,
  )
  const parsedProfiles = parseProfiles(given.profiles)
  const profiles = given.profiles === undefined || given.profiles === null ? DEFAULTS.profiles : parsedProfiles
  const cfg: Config = {
    ...DEFAULTS,
    ...given,
    tiers: { ...DEFAULTS.tiers, ...(given.tiers ?? {}) },
    // Part switches: keep defaults when grouped/flat options pass null or a non-boolean.
    sizing: boolFlag(given.sizing, DEFAULTS.sizing),
    complexity: boolFlag(given.complexity, DEFAULTS.complexity),
    briefs: boolFlag(given.briefs, DEFAULTS.briefs),
    grill: boolFlag(given.grill, DEFAULTS.grill),
    worktrees: boolFlag(given.worktrees, DEFAULTS.worktrees),
    agents: boolFlag(given.agents, DEFAULTS.agents),
    tasks: boolFlag(given.tasks, DEFAULTS.tasks),
    status: boolFlag(given.status, DEFAULTS.status),
    init: boolFlag(given.init, DEFAULTS.init),
    areas: boolFlag(given.areas, DEFAULTS.areas),
    cloneMissing: boolFlag(given.cloneMissing, DEFAULTS.cloneMissing),
    narrate: boolFlag(given.narrate, DEFAULTS.narrate),
    installDeps: boolFlag(given.installDeps, DEFAULTS.installDeps),
    chiefSelfImpl: boolFlag(given.chiefSelfImpl, DEFAULTS.chiefSelfImpl),
    reviewAxes: boolFlag(given.reviewAxes, DEFAULTS.reviewAxes),
    seams: boolFlag(given.seams, DEFAULTS.seams),
    spec: boolFlag(given.spec, DEFAULTS.spec),
    prototype: boolFlag(given.prototype, DEFAULTS.prototype),
    frontier: boolFlag(given.frontier, DEFAULTS.frontier),
    bugLoop: boolFlag(given.bugLoop, DEFAULTS.bugLoop),
    continuation: boolFlag(given.continuation, DEFAULTS.continuation),
    prDraft: boolFlag(given.prDraft, DEFAULTS.prDraft),
    prCloses: boolFlag(given.prCloses, DEFAULTS.prCloses),
    closeWikiLine: boolFlag(given.closeWikiLine, DEFAULTS.closeWikiLine),
    closeRetro: boolFlag(given.closeRetro, DEFAULTS.closeRetro),
    lowNeedsSize: boolFlag(given.lowNeedsSize, DEFAULTS.lowNeedsSize),
    discoverAgents: boolFlag(given.discoverAgents, DEFAULTS.discoverAgents),
    sidebar: boolFlag(given.sidebar, DEFAULTS.sidebar),
    sidebarFooterStatus: boolFlag(given.sidebarFooterStatus, DEFAULTS.sidebarFooterStatus),
    sidebarSessionOnly: boolFlag(given.sidebarSessionOnly, DEFAULTS.sidebarSessionOnly),
    // Path strings: null/number from `paths.*` must not reach `.replace` in agentSpecs.
    home: stringPath(given.home, DEFAULTS.home),
    stateDir: stringPath(given.stateDir, DEFAULTS.stateDir),
    wikiPath: stringPath(given.wikiPath, DEFAULTS.wikiPath),
    areaRoot: stringPath(given.areaRoot, DEFAULTS.areaRoot),
    worktreePath: stringPath(given.worktreePath, DEFAULTS.worktreePath),
    branch: stringPath(given.branch, DEFAULTS.branch),
    branchTemplate: stringPath(given.branchTemplate, DEFAULTS.branchTemplate),
    statusBase: stringPath(given.statusBase, DEFAULTS.statusBase),
    worktreeBackend: parseWorktreeBackend(given.worktreeBackend, DEFAULTS.worktreeBackend),
    worktrunkCommand: stringPath(given.worktrunkCommand, DEFAULTS.worktrunkCommand),
    subRepoRoot: subRepoRootOf(given.subRepoRoot),
    keyBoard: stringPath(given.keyBoard, DEFAULTS.keyBoard),
    keySidebarUp: stringPath(given.keySidebarUp, DEFAULTS.keySidebarUp),
    keySidebarDown: stringPath(given.keySidebarDown, DEFAULTS.keySidebarDown),
    keySidebarOpen: stringPath(given.keySidebarOpen, DEFAULTS.keySidebarOpen),
    keySidebarBoard: stringPath(given.keySidebarBoard, DEFAULTS.keySidebarBoard),
    keySidebarJump: stringPath(given.keySidebarJump, DEFAULTS.keySidebarJump),
    keySidebarRefresh: stringPath(given.keySidebarRefresh, DEFAULTS.keySidebarRefresh),
    keyBoardLeft: stringPath(given.keyBoardLeft, DEFAULTS.keyBoardLeft),
    keyBoardRight: stringPath(given.keyBoardRight, DEFAULTS.keyBoardRight),
    keyBoardUp: stringPath(given.keyBoardUp, DEFAULTS.keyBoardUp),
    keyBoardDown: stringPath(given.keyBoardDown, DEFAULTS.keyBoardDown),
    keyBoardOpen: stringPath(given.keyBoardOpen, DEFAULTS.keyBoardOpen),
    keyBoardInstall: stringPath(given.keyBoardInstall, DEFAULTS.keyBoardInstall),
    keyBoardDismiss: stringPath(given.keyBoardDismiss, DEFAULTS.keyBoardDismiss),
    prCreator,
    delegate,
    allowAgents,
    continuationRetries,
    sidebarSections,
    liveCapture: boolFlag(given.liveCapture, DEFAULTS.liveCapture),
    strictActual: parseStrictActual(given.strictActual, DEFAULTS.strictActual),
    strictTiers: parseStrictTiers(given.strictTiers, DEFAULTS.strictTiers),
    routing: parseRouting(given.routing, DEFAULTS.routing, warn),
    profile: typeof given.profile === "string" && given.profile.trim() ? given.profile.trim() : DEFAULTS.profile,
    profileOrder: parseProfileOrder(given.profileOrder, DEFAULTS.profileOrder),
    profiles,
    permissions: parsePermissions(options?.permissions, warn),
  }
  assertProfileConfig(cfg)
  return cfg
}

const PERMISSION_ROLES = new Set(["chief", "scout", "worker", "reviewer", "pr-creator"])

function parsePermissions(raw: unknown, warn: (message: string) => void): StoredPermissions | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isPlainObject(raw)) {
    warn("opencode-chief-of-staff: permissions must be an object. Today's agent rules stay in place.")
    return undefined
  }
  const source = raw.source
  if (source !== "detected" && source !== "strict" && source !== "kept") {
    warn("opencode-chief-of-staff: permissions.source must be detected, strict, or kept. Today's agent rules stay in place.")
    return undefined
  }
  const roles: StoredPermissions["roles"] = {}
  if (isPlainObject(raw.roles)) {
    for (const [role, list] of Object.entries(raw.roles)) {
      if (!PERMISSION_ROLES.has(role)) {
        warn(`opencode-chief-of-staff: permissions.roles.${role} is not a profile role and was ignored.`)
        continue
      }
      if (!Array.isArray(list)) continue
      const rules: StoredRule[] = []
      for (const item of list) {
        if (!isPlainObject(item)) continue
        const effect = item.effect
        if (typeof item.action !== "string" || typeof item.resource !== "string") continue
        if (effect !== "allow" && effect !== "ask" && effect !== "deny") {
          warn(`opencode-chief-of-staff: a permissions rule for ${role} was dropped.`)
          continue
        }
        rules.push({ action: item.action, resource: item.resource, effect })
      }
      roles[role as keyof StoredPermissions["roles"]] = rules
    }
  }
  const commands = isPlainObject(raw.commands) ? raw.commands : {}
  const list = (value: unknown) => (Array.isArray(value) ? value.map((item) => String(item)) : [])
  return {
    source,
    ecosystems: list(raw.ecosystems),
    commands: { build: list(commands.build), test: list(commands.test), lint: list(commands.lint) },
    roles,
  }
}

// Default `[pr]` → pr-creator when the built-in agent is on; an explicit user map entry wins.
function mergePrDelegate(delegate: Config["delegate"], prCreator: boolean): Config["delegate"] {
  if (!prCreator) return { ...delegate }
  const keys = Object.keys(delegate).map((key) => key.trim().replace(/^\[|\]$/g, ""))
  if (keys.includes("pr")) return { ...delegate }
  return {
    ...delegate,
    pr: { agent: "pr-creator", work: true, tier: "mid" },
  }
}

function parseWorktreeBackend(raw: unknown, fallback: WorktreeBackend): WorktreeBackend {
  if (raw === undefined || raw === null || raw === "") return fallback
  const text = String(raw).trim().toLowerCase()
  if (text === "git" || text === "worktrunk") return text
  return fallback
}

function parseSidebarSections(raw: unknown): SidebarSection[] {
  if (!Array.isArray(raw)) return DEFAULTS.sidebarSections
  const allowed = new Set<string>(SIDEBAR_SECTIONS)
  return [...new Set(raw.map((item) => String(item).trim()).filter((item): item is SidebarSection => allowed.has(item)))]
}

// Normalise plugin options into label -> entry. Unknown tiers are dropped so the agent model wins.
// A non-empty `model` is kept as a pin; the router validates it against the live list (fail-closed).
export function parseDelegate(delegate: Config["delegate"]): Map<string, DelegateEntry> {
  const out = new Map<string, DelegateEntry>()
  for (const [rawKey, raw] of Object.entries(delegate ?? {})) {
    const key = rawKey.trim().replace(/^\[|\]$/g, "")
    if (!key || !/^[a-z][a-z0-9/-]*$/.test(key)) continue
    const kind = key.split("/")[0]
    const builtinWork = kind === "impl" || kind === "review"
    let agent = ""
    let work = builtinWork
    let tier: string | undefined
    let model: string | undefined
    if (typeof raw === "string") {
      agent = raw.trim()
    } else if (raw && typeof raw === "object") {
      agent = String(raw.agent ?? "").trim()
      // Custom labels need an explicit work: true for the worktree move; remapped impl/review keep it unless false.
      work = raw.work === undefined ? builtinWork : raw.work === true
      tier = raw.tier && TIER_NAMES.has(raw.tier) ? raw.tier : undefined
      const pinned = typeof raw.model === "string" ? raw.model.trim() : ""
      model = pinned || undefined
    } else continue
    if (!agent || !/^[a-z][\w-]*$/.test(agent)) continue
    out.set(key, model ? { agent, work, tier, model } : { agent, work, tier })
  }
  return out
}

// User agents eligible for discovery into the allowlist and chief prompt.
export function discoverableAgents(
  listed: readonly { id: string; description?: string; mode?: string; hidden?: boolean }[],
) {
  return listed.filter((agent) => {
    if (!agent?.id || BUILTIN_AGENTS.has(agent.id)) return false
    if (agent.hidden) return false
    const mode = agent.mode ?? "all"
    return mode === "subagent" || mode === "all"
  })
}

export function builtinAgentIds() {
  return BUILTIN_AGENTS
}

// Every folder that may hold clones. A single string stays one entry.
export function repoRoots(cfg: Config): string[] {
  const value = cfg.subRepoRoot
  const list = Array.isArray(value) ? value : [value]
  return [...new Set(list.map((root) => root.trim()).filter(Boolean))]
}

// New-install / prompt label when disk has not been consulted. Empty config means `.chief`.
export function stateDirOf(cfg: { stateDir?: string }): string {
  const given = (cfg.stateDir ?? "").trim().replace(/\\/g, "/").replace(/\/$/, "")
  return given || ".chief"
}

// The branch task_worktree creates, unless the caller passes one.
// {wi} is the trailing number in the task id (T-12 -> 12), or the whole id when it has none.
export function branchName(cfg: Config, task: string, repo = "") {
  const template = cfg.branchTemplate.trim() || cfg.branch
  const wi = /(?:^|[^0-9])(\d+)$/.exec(task)?.[1] ?? task
  return template.replaceAll("{task}", task).replaceAll("{wi}", wi).replaceAll("{repo}", repo)
}
