// Maps a detection result to the permission rules init will propose for each profile role.
// agentSpecs does not read this until the runtime pull request. Last match wins.
import { allowedSubagents, type CustomAgents, type Rule } from "./prompts.ts"
import { stateDirOf, type Config } from "../config/resolve.ts"
import type { ProjectDetection } from "../detect/project.ts"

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

function commandRule(command: string) {
  return `${command} *`
}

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

function chiefRules(cfg: Config, custom: CustomAgents): Rule[] {
  const state = stateDirOf(cfg)
  const areaRoot = cfg.areaRoot.replace(/\\/g, "/").replace(/\/$/, "") || "areas"
  const wiki = cfg.wikiPath.replace(/\\/g, "/").replace(/\/$/, "")
  return [
    ...(cfg.chiefSelfImpl && cfg.complexity ? [] : [deny("edit", "*")]),
    allow("edit", `${state}/**`),
    allow("edit", `${wiki}/**`),
    ...(cfg.areas ? [allow("edit", `${areaRoot}/**`)] : []),
    deny("subagent", "*"),
    ...allowedSubagents(cfg, custom).map((id) => allow("subagent", id)),
    ask("shell", "*"),
    ...inspectAllows(),
    ...tail(cfg),
  ]
}

function scoutRules(cfg: Pick<Config, "push">): Rule[] {
  return [deny("edit", "*"), deny("shell", "*"), ...inspectAllows(), ...readAllows(), ...tail(cfg)]
}

function workerRules(detection: ProjectDetection, cfg: Pick<Config, "push">): Rule[] {
  const detected = [...detection.commands.build, ...detection.commands.test, ...detection.commands.lint]
  return [
    deny("shell", "*"),
    ...inspectAllows(),
    allow("shell", "git add *"),
    allow("shell", "git commit *"),
    ...detected.map((command) => allow("shell", commandRule(command))),
    ...detection.unclassifiedCommands.map((command) => ask("shell", commandRule(command))),
    ...readAllows(),
    ...tail(cfg),
  ]
}

function reviewerRules(detection: ProjectDetection, cfg: Pick<Config, "push">): Rule[] {
  const checks = [...detection.commands.test, ...detection.commands.lint]
  return [
    deny("edit", "*"),
    deny("shell", "*"),
    ...inspectAllows(),
    ...checks.map((command) => allow("shell", commandRule(command))),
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
    allow("shell", "gh pr create *"),
    allow("shell", "gh pr view *"),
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

/** Strict detections pass empty command lists, so the worker keeps edit and commit and no project command. */
export function rolePermissions(
  detection: ProjectDetection,
  cfg: Config,
  custom: CustomAgents = { allow: [] },
): RolePermissionSet {
  const strict: ProjectDetection =
    detection.status === "found"
      ? detection
      : { ...detection, commands: { build: [], test: [], lint: [] }, unclassifiedCommands: [] }
  return {
    chief: chiefRules(cfg, custom),
    scout: scoutRules(cfg),
    worker: workerRules(strict, cfg),
    reviewer: reviewerRules(strict, cfg),
    "pr-creator": prCreatorRules(cfg),
  }
}
