import { KEY_FLAT_FIELDS } from "./keys.ts"

// One row per grouped option. `flat` is the internal Config field name. Options are accepted in groups only.
// Boolean and path rows are the fields resolveConfig re-coerces after the defaults spread.
export type ConfigField = {
  group: string
  nested: string
  flat: string
  coerce?: "bool" | "path"
}

const FEATURE_FIELDS: ConfigField[] = [
  { group: "features", nested: "briefs", flat: "briefs", coerce: "bool" },
  { group: "features", nested: "grill", flat: "grill", coerce: "bool" },
  { group: "features", nested: "worktrees", flat: "worktrees", coerce: "bool" },
  { group: "features", nested: "tasks", flat: "tasks", coerce: "bool" },
  { group: "features", nested: "status", flat: "status", coerce: "bool" },
  { group: "features", nested: "init", flat: "init", coerce: "bool" },
  { group: "features", nested: "areas", flat: "areas", coerce: "bool" },
  { group: "features", nested: "cloneMissing", flat: "cloneMissing", coerce: "bool" },
  { group: "features", nested: "narrate", flat: "narrate", coerce: "bool" },
  { group: "features", nested: "continuation", flat: "continuation", coerce: "bool" },
  { group: "features", nested: "historyDays", flat: "historyDays" },
  { group: "features", nested: "continuationRetries", flat: "continuationRetries" },
  { group: "features", nested: "installDeps", flat: "installDeps", coerce: "bool" },
  { group: "features", nested: "reviewAxes", flat: "reviewAxes", coerce: "bool" },
  { group: "features", nested: "spec", flat: "spec", coerce: "bool" },
  { group: "features", nested: "frontier", flat: "frontier", coerce: "bool" },
]

const MODEL_FIELDS: ConfigField[] = [
  { group: "models", nested: "maxStrongPerSession", flat: "maxStrongPerSession" },
  { group: "models", nested: "liveCapture", flat: "liveCapture", coerce: "bool" },
  { group: "models", nested: "strictActual", flat: "strictActual" },
  { group: "models", nested: "strictTiers", flat: "strictTiers" },
  { group: "models", nested: "profile", flat: "profile" },
  { group: "models", nested: "profileOrder", flat: "profileOrder" },
  { group: "models", nested: "profiles", flat: "profiles" },
]

const AGENT_FIELDS: ConfigField[] = [
  { group: "agents", nested: "map", flat: "delegate" },
  { group: "agents", nested: "allow", flat: "allowAgents" },
  { group: "agents", nested: "discover", flat: "discoverAgents", coerce: "bool" },
  { group: "agents", nested: "prCreator", flat: "prCreator", coerce: "bool" },
]

const GIT_FIELDS: ConfigField[] = [
  { group: "git", nested: "push", flat: "push" },
  { group: "git", nested: "statusBase", flat: "statusBase", coerce: "path" },
  { group: "git", nested: "worktrees", flat: "worktreeBackend" },
  { group: "git", nested: "worktrunk", flat: "worktrunkCommand", coerce: "path" },
]

const PR_FIELDS: ConfigField[] = [
  { group: "pr", nested: "push", flat: "prPush" },
  { group: "pr", nested: "draft", flat: "prDraft", coerce: "bool" },
  { group: "pr", nested: "closes", flat: "prCloses", coerce: "bool" },
]

const BUDGET_FIELDS: ConfigField[] = [
  { group: "budget", nested: "taskUsd", flat: "taskBudgetUsd" },
]

const PATH_FIELDS_SCHEMA: ConfigField[] = [
  { group: "paths", nested: "home", flat: "home", coerce: "path" },
  { group: "paths", nested: "stateDir", flat: "stateDir", coerce: "path" },
  { group: "paths", nested: "wiki", flat: "wikiPath", coerce: "path" },
  { group: "paths", nested: "areas", flat: "areaRoot", coerce: "path" },
  { group: "paths", nested: "repos", flat: "subRepoRoot" },
  { group: "paths", nested: "worktree", flat: "worktreePath", coerce: "path" },
  { group: "paths", nested: "branch", flat: "branch", coerce: "path" },
  { group: "paths", nested: "branchTemplate", flat: "branchTemplate", coerce: "path" },
]

const VERIFY_FIELDS: ConfigField[] = [
  { group: "completion", nested: "requirements", flat: "completionRequirements" },
  { group: "verify", nested: "timeoutMs", flat: "verifyTimeoutMs" },
]

const CLOSE_FIELDS: ConfigField[] = [
  { group: "close", nested: "wikiLine", flat: "closeWikiLine", coerce: "bool" },
  { group: "close", nested: "retro", flat: "closeRetro", coerce: "bool" },
]

const CONTEXT_FIELDS: ConfigField[] = [
  { group: "context", nested: "replyLines", flat: "replyLines" },
  { group: "context", nested: "mapMaxLines", flat: "mapMaxLines" },
]

const SIDEBAR_FIELDS: ConfigField[] = [
  { group: "sidebar", nested: "enabled", flat: "sidebar", coerce: "bool" },
  { group: "sidebar", nested: "footerStatus", flat: "sidebarFooterStatus", coerce: "bool" },
  { group: "sidebar", nested: "sessionOnly", flat: "sidebarSessionOnly", coerce: "bool" },
  { group: "sidebar", nested: "sections", flat: "sidebarSections" },
]

const KEY_FIELDS: ConfigField[] = Object.entries(KEY_FLAT_FIELDS).map(([nested, flat]) => ({
  group: "keys",
  nested,
  flat,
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

// Flat keys that are no longer accepted, with the grouped path to use (for the one-time warning).
export const FLAT_TO_GROUPED: Record<string, string> = Object.fromEntries(
  CONFIG_FIELDS.map((row) => [row.flat, `${row.group}.${row.nested}`]),
)

export const BOOL_FIELDS = CONFIG_FIELDS.filter((row) => row.coerce === "bool").map((row) => row.flat)
export const PATH_FIELDS = CONFIG_FIELDS.filter((row) => row.coerce === "path").map((row) => row.flat)
