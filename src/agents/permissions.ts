// Maps the standing tool list to the permission rules init will propose for each profile role.
// agentSpecs does not read this until the runtime pull request. Last match wins.
import { allowedSubagents, type CustomAgents, type Rule } from "./prompts.ts"
import { stateDirOf, type Config } from "../config/resolve.ts"

export type PermissionRole = "chief" | "scout" | "worker" | "reviewer" | "pr-creator"

export type RolePermissionSet = Record<PermissionRole, Rule[]>

const deny = (action: string, resource: string): Rule => ({ action, resource, effect: "deny" })
const allow = (action: string, resource: string): Rule => ({ action, resource, effect: "allow" })
const ask = (action: string, resource: string): Rule => ({ action, resource, effect: "ask" })

const INSPECT = [
  "git status *",
  "git diff *",
  "git log *",
  "git show *",
  "git rev-parse *",
  "ls *",
  "pwd",
] as const

/** Shell prefixes the reviewer may run after the proposal is accepted (worker uses broad shell instead). */
export const STANDING_TOOLS = [
  "npm *",
  "pnpm *",
  "yarn *",
  "bun *",
  "npx *",
  "cargo *",
  "go *",
  "python *",
  "python3 *",
  "pytest *",
  "uv *",
  "poetry *",
  "pip *",
  "ruff *",
  "mypy *",
  "make *",
  "mvn *",
  "gradle *",
  "./gradlew *",
  "dotnet *",
] as const

function inspectAllows() {
  return INSPECT.map((resource) => allow("shell", resource))
}

function readAllows() {
  return [
    allow("read", "*"),
    allow("glob", "*"),
    allow("grep", "*"),
    ask("read", "*.env"),
    ask("read", "*.env.*"),
    allow("read", "*.env.example"),
  ]
}

function pushDeny(cfg: Pick<Config, "push">) {
  return cfg.push === "deny" ? [deny("shell", "git push *")] : []
}

function tail(cfg: Pick<Config, "push">) {
  return [...pushDeny(cfg), deny("shell", "sudo *"), deny("shell", "rm *"), deny("external_directory", "*")]
}

/** Safety denials for the chief when shell is otherwise broad (no external_directory deny). */
function chiefTail(cfg: Pick<Config, "push">) {
  return [...pushDeny(cfg), deny("shell", "sudo *"), deny("shell", "rm *")]
}

function chiefRules(cfg: Config, custom: CustomAgents): Rule[] {
  const state = stateDirOf(cfg)
  const areaRoot = cfg.areaRoot.replace(/\\/g, "/").replace(/\/$/, "") || "areas"
  const wiki = cfg.wikiPath.replace(/\\/g, "/").replace(/\/$/, "")
  // Broad shell and external paths so the chief can act without OpenCode asks; prompts still favour sub-agents.
  return [
    deny("edit", "*"),
    allow("edit", `${state}/**`),
    allow("edit", `${wiki}/**`),
    ...(cfg.areas ? [allow("edit", `${areaRoot}/**`)] : []),
    deny("subagent", "*"),
    ...allowedSubagents(cfg, custom).map((id) => allow("subagent", id)),
    allow("question", "*"),
    allow("shell", "*"),
    allow("external_directory", "*"),
    ...readAllows(),
    ...chiefTail(cfg),
  ]
}

function scoutRules(cfg: Pick<Config, "push">): Rule[] {
  return [deny("edit", "*"), deny("shell", "*"), ...inspectAllows(), ...readAllows(), ...tail(cfg)]
}

function toolAllows(strict: boolean) {
  if (strict) return []
  return STANDING_TOOLS.map((resource) => allow("shell", resource))
}

/** Safety denials that still apply when the worker otherwise matches OpenCode's build agent. */
function workerTail(cfg: Pick<Config, "push">) {
  return [...pushDeny(cfg), deny("shell", "sudo *"), deny("shell", "rm *")]
}

function workerRules(strict: boolean, cfg: Pick<Config, "push">): Rule[] {
  // Strict keeps a narrow shell: inspect, add, and commit only.
  if (strict) {
    return [
      deny("shell", "*"),
      ...inspectAllows(),
      allow("shell", "git add *"),
      allow("shell", "git commit *"),
      ...readAllows(),
      ...workerTail(cfg),
      deny("external_directory", "*"),
    ]
  }
  // Accept matches OpenCode's build agent: broad tools, env asks, no git push / sudo / rm.
  // Explicit external_directory allow so OpenCode does not ask for paths outside the worktree.
  return [
    allow("question", "*"),
    allow("shell", "*"),
    allow("external_directory", "*"),
    ...readAllows(),
    ...workerTail(cfg),
  ]
}

function reviewerRules(strict: boolean, cfg: Pick<Config, "push">): Rule[] {
  return [
    deny("edit", "*"),
    deny("shell", "*"),
    ...inspectAllows(),
    ...toolAllows(strict),
    ...readAllows(),
    ...tail(cfg),
  ]
}

function prCreatorRules(cfg: Pick<Config, "push" | "stateDir" | "statusBase">): Rule[] {
  const state = stateDirOf(cfg)
  const base = (cfg.statusBase || "main").trim() || "main"
  const blocked = [...new Set([base, "main", "master"])]
  return [
    deny("edit", "*"),
    allow("edit", `${state}/**`),
    deny("shell", "*"),
    ...inspectAllows(),
    allow("shell", "git push *"),
    deny("shell", "git push --force *"),
    deny("shell", "git push -f *"),
    deny("shell", "git push --force-with-lease *"),
    deny("shell", "git push * --force"),
    deny("shell", "git push * --force-with-lease"),
    deny("shell", "git push * -f"),
    ...blocked.flatMap((name) => [
      deny("shell", `git push origin ${name}`),
      deny("shell", `git push origin ${name} *`),
      deny("shell", `git push * ${name}`),
    ]),
    ...readAllows(),
    deny("shell", "sudo *"),
    deny("shell", "rm *"),
    deny("external_directory", "*"),
  ]
}

/** Strict proposals omit standing tools and narrow the worker shell. The worker keeps edit and commit. */
export function rolePermissions(
  cfg: Config,
  opts: { strict?: boolean } = {},
  custom: CustomAgents = { allow: [] },
): RolePermissionSet {
  const strict = opts.strict === true
  return {
    chief: chiefRules(cfg, custom),
    scout: scoutRules(cfg),
    worker: workerRules(strict, cfg),
    reviewer: reviewerRules(strict, cfg),
    "pr-creator": prCreatorRules(cfg),
  }
}
