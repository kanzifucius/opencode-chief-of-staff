import { KEY_FLAT_FIELDS } from "./keys.ts"

// One row per grouped option. `legacy` marks a flat alias that still works and warns.
// Boolean and path rows are the fields resolveConfig re-coerces after the defaults spread.
export type ConfigField = {
  group: string
  nested: string
  flat: string
  legacy?: true
  coerce?: "bool" | "path"
}

const FEATURE_FIELDS: ConfigField[] = [
  { group: "features", nested: "sizing", flat: "sizing", legacy: true, coerce: "bool" },
  { group: "features", nested: "complexity", flat: "complexity", legacy: true, coerce: "bool" },
  { group: "features", nested: "briefs", flat: "briefs", legacy: true, coerce: "bool" },
  { group: "features", nested: "grill", flat: "grill", coerce: "bool" },
  { group: "features", nested: "worktrees", flat: "worktrees", legacy: true, coerce: "bool" },
  { group: "features", nested: "tasks", flat: "tasks", legacy: true, coerce: "bool" },
  { group: "features", nested: "status", flat: "status", legacy: true, coerce: "bool" },
  { group: "features", nested: "init", flat: "init", legacy: true, coerce: "bool" },
  { group: "features", nested: "areas", flat: "areas", legacy: true, coerce: "bool" },
  { group: "features", nested: "cloneMissing", flat: "cloneMissing", legacy: true, coerce: "bool" },
  { group: "features", nested: "narrate", flat: "narrate", legacy: true, coerce: "bool" },
  { group: "features", nested: "continuation", flat: "continuation", legacy: true, coerce: "bool" },
  { group: "features", nested: "continuationRetries", flat: "continuationRetries", legacy: true },
  { group: "features", nested: "installDeps", flat: "installDeps", legacy: true, coerce: "bool" },
  { group: "features", nested: "chiefSelfImpl", flat: "chiefSelfImpl", legacy: true, coerce: "bool" },
  { group: "features", nested: "reviewAxes", flat: "reviewAxes", coerce: "bool" },
  { group: "features", nested: "seams", flat: "seams", coerce: "bool" },
  { group: "features", nested: "spec", flat: "spec", coerce: "bool" },
  { group: "features", nested: "prototype", flat: "prototype", coerce: "bool" },
  { group: "features", nested: "frontier", flat: "frontier", coerce: "bool" },
  { group: "features", nested: "bugLoop", flat: "bugLoop", coerce: "bool" },
  { group: "features", nested: "registerAgents", flat: "agents", legacy: true, coerce: "bool" },
]

const MODEL_FIELDS: ConfigField[] = [
  { group: "models", nested: "tiers", flat: "tiers", legacy: true },
  { group: "models", nested: "maxStrongPerSession", flat: "maxStrongPerSession", legacy: true },
  { group: "models", nested: "liveCapture", flat: "liveCapture", legacy: true, coerce: "bool" },
  { group: "models", nested: "strictActual", flat: "strictActual", legacy: true },
  { group: "models", nested: "strictTiers", flat: "strictTiers", legacy: true },
  { group: "models", nested: "routing", flat: "routing" },
  { group: "models", nested: "profile", flat: "profile" },
  { group: "models", nested: "profileOrder", flat: "profileOrder" },
  { group: "models", nested: "profiles", flat: "profiles" },
]

const AGENT_FIELDS: ConfigField[] = [
  { group: "agents", nested: "map", flat: "delegate", legacy: true },
  { group: "agents", nested: "allow", flat: "allowAgents", legacy: true },
  { group: "agents", nested: "discover", flat: "discoverAgents", legacy: true, coerce: "bool" },
  { group: "agents", nested: "prCreator", flat: "prCreator", legacy: true, coerce: "bool" },
]

const GIT_FIELDS: ConfigField[] = [
  { group: "git", nested: "push", flat: "push", legacy: true },
  { group: "git", nested: "statusBase", flat: "statusBase", legacy: true, coerce: "path" },
  { group: "git", nested: "worktrees", flat: "worktreeBackend", legacy: true },
  { group: "git", nested: "worktrunk", flat: "worktrunkCommand", legacy: true, coerce: "path" },
]

const PR_FIELDS: ConfigField[] = [
  { group: "pr", nested: "push", flat: "prPush", legacy: true },
  { group: "pr", nested: "draft", flat: "prDraft", legacy: true, coerce: "bool" },
  { group: "pr", nested: "closes", flat: "prCloses", legacy: true, coerce: "bool" },
]

const BUDGET_FIELDS: ConfigField[] = [
  { group: "budget", nested: "taskUsd", flat: "taskBudgetUsd", legacy: true },
]

const PATH_FIELDS_SCHEMA: ConfigField[] = [
  { group: "paths", nested: "home", flat: "home", legacy: true, coerce: "path" },
  { group: "paths", nested: "stateDir", flat: "stateDir", legacy: true, coerce: "path" },
  { group: "paths", nested: "wiki", flat: "wikiPath", legacy: true, coerce: "path" },
  { group: "paths", nested: "areas", flat: "areaRoot", legacy: true, coerce: "path" },
  { group: "paths", nested: "repos", flat: "subRepoRoot", legacy: true },
  { group: "paths", nested: "worktree", flat: "worktreePath", legacy: true, coerce: "path" },
  { group: "paths", nested: "branch", flat: "branch", legacy: true, coerce: "path" },
  { group: "paths", nested: "branchTemplate", flat: "branchTemplate", legacy: true, coerce: "path" },
]

const SIZING_FIELDS: ConfigField[] = [
  { group: "sizing", nested: "lightMaxTokens", flat: "lightMaxTokens", legacy: true },
  { group: "sizing", nested: "deepMinRepos", flat: "deepMinRepos", legacy: true },
  { group: "sizing", nested: "lowNeedsSize", flat: "lowNeedsSize", legacy: true, coerce: "bool" },
]

const COMPLEXITY_FIELDS: ConfigField[] = [
  { group: "complexity", nested: "highMinDirs", flat: "highMinDirs", legacy: true },
  { group: "complexity", nested: "lowMaxFiles", flat: "lowMaxFiles", legacy: true },
]

const VERIFY_FIELDS: ConfigField[] = [
  { group: "verify", nested: "timeoutMs", flat: "verifyTimeoutMs", legacy: true },
]

const CLOSE_FIELDS: ConfigField[] = [
  { group: "close", nested: "wikiLine", flat: "closeWikiLine", legacy: true, coerce: "bool" },
  { group: "close", nested: "retro", flat: "closeRetro", coerce: "bool" },
]

const CONTEXT_FIELDS: ConfigField[] = [
  { group: "context", nested: "replyLines", flat: "replyLines", legacy: true },
  { group: "context", nested: "mapMaxLines", flat: "mapMaxLines", legacy: true },
]

const SIDEBAR_FIELDS: ConfigField[] = [
  { group: "sidebar", nested: "enabled", flat: "sidebar", legacy: true, coerce: "bool" },
  { group: "sidebar", nested: "footerStatus", flat: "sidebarFooterStatus", legacy: true, coerce: "bool" },
  { group: "sidebar", nested: "sessionOnly", flat: "sidebarSessionOnly", legacy: true, coerce: "bool" },
  { group: "sidebar", nested: "sections", flat: "sidebarSections", legacy: true },
]

const KEY_FIELDS: ConfigField[] = Object.entries(KEY_FLAT_FIELDS).map(([nested, flat]) => ({
  group: "keys",
  nested,
  flat,
  legacy: true as const,
  coerce: "path" as const,
}))

export const CONFIG_FIELDS: ConfigField[] = [
  ...FEATURE_FIELDS,
  ...MODEL_FIELDS,
  ...AGENT_FIELDS,
  ...GIT_FIELDS,
  ...PR_FIELDS,
  ...BUDGET_FIELDS,
  ...PATH_FIELDS_SCHEMA,
  ...SIZING_FIELDS,
  ...COMPLEXITY_FIELDS,
  ...VERIFY_FIELDS,
  ...CLOSE_FIELDS,
  ...CONTEXT_FIELDS,
  ...SIDEBAR_FIELDS,
  ...KEY_FIELDS,
]

function groupFields(rows: ConfigField[]): Record<string, Record<string, string>> {
  const groups: Record<string, Record<string, string>> = {}
  for (const row of rows) {
    const fields = groups[row.group] ?? {}
    fields[row.nested] = row.flat
    groups[row.group] = fields
  }
  return groups
}

export const GROUP_FIELDS = groupFields(CONFIG_FIELDS)

// Flat keys that have a preferred grouped path (for deprecation warnings).
export const FLAT_TO_GROUPED: Record<string, string> = Object.fromEntries(
  CONFIG_FIELDS.filter((row) => row.legacy).map((row) => [row.flat, `${row.group}.${row.nested}`]),
)

export const BOOL_FIELDS = CONFIG_FIELDS.filter((row) => row.coerce === "bool").map((row) => row.flat)
export const PATH_FIELDS = CONFIG_FIELDS.filter((row) => row.coerce === "path").map((row) => row.flat)
