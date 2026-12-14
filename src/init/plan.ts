import { readdir, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { agentSpecs } from "../agents/prompts.ts"
import { rolePermissions } from "../agents/permissions.ts"
import { stateDirOf, type Config } from "../config/resolve.ts"
import { exists, type Store } from "../store/paths.ts"
import { renderTemplate } from "../templates.ts"
import { mergeAgentFrontmatter } from "./agents.ts"
import {
  agentText,
  detectForInit,
  permissionDiff,
  permissionsBlock,
  proposalText,
  ruleLines,
  specsFromRoles,
  strictDetection,
  withPermissionsConfig,
  type PermissionChoice,
} from "./permissions-write.ts"
import { mergeChiefSection } from "./skeleton.ts"
import type { InitMode } from "./result.ts"

function userConfigDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.join(base, "opencode")
}

const CONFIG_FILES = [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"]
const GLOBAL_CONFIG_FILES = ["opencode.jsonc", "opencode.json"]
const GITIGNORE_LINES = ["repos/", ".opencode/node_modules/"]
const CHIEF_SECTION = "## Chief of staff\n"

export type InitPlanInput = {
  here: string
  home?: string
  store?: Store
  cfg?: Config
  mode: InitMode
  scope: "local" | "global"
  permissions: PermissionChoice
  agents?: string[]
  area?: "sample" | "keep" | "name"
  namedArea?: string
  extraCommands?: string[]
}

export type InitPlan = {
  detection: Awaited<ReturnType<typeof detectForInit>>
  proposal: string
  mode: InitMode
  scope: "local" | "global"
  permissions: PermissionChoice
  created: string[]
  updated: string[]
  backedUp: string[]
  skipped: string[]
  untouched: string[]
  notes: string[]
  agents?: string[]
}

function shown(home: string | undefined, file: string) {
  if (!home) return file
  const rel = path.relative(home, file)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return file
  return rel.split(path.sep).join("/")
}

function gitignoreEntry(stateDir: string) {
  const rel = stateDir.replace(/\\/g, "/").replace(/\/$/, "") || ".chief"
  return `${rel}/`
}

function agentsPointers(wikiPath: string, stateDir: string) {
  return renderTemplate("init/agents-layout.md", { stateDir, wikiPath })
}

function localAgents(home: string | undefined, stateDir: string) {
  const where = home ? renderTemplate("init/agents-local-home.md", { home, stateDir }) : ""
  return renderTemplate("init/agents-local.md", { where })
}

function withDefaultAgent(text: string): { changed: boolean; unusable: boolean } {
  if (/"default_agent"\s*:/.test(text)) return { changed: false, unusable: false }
  const brace = text.indexOf("{")
  if (brace < 0) return { changed: false, unusable: true }
  return { changed: true, unusable: false }
}

function permissionsOf(text: string) {
  const lines = text.split(/\r?\n/)
  const found: string[] = []
  let inPermissions = false
  for (const line of lines) {
    if (/^permissions:\s*$/.test(line)) {
      inPermissions = true
      continue
    }
    if (inPermissions) {
      if (/^\s+- /.test(line)) found.push(line.trim())
      else inPermissions = false
    }
  }
  return found
}

async function planHome(store: Store, cfg: Config | undefined, mode: InitMode, plan: InitPlan, area?: "sample" | "keep" | "name", namedArea?: string) {
  const home = store.home
  const withAreas = cfg?.areas !== false
  const areaRoot = cfg?.areaRoot ?? "areas"
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const stateDir = store.stateDir || stateDirOf(cfg ?? { stateDir: "" })

  const ensureDir = async (rel: string) => {
    if (await exists(path.join(home, rel))) plan.skipped.push(`${rel}/`)
    else plan.created.push(`${rel}/`)
  }
  const ensureFile = async (rel: string, template: boolean) => {
    const file = path.join(home, rel)
    if (await exists(file)) {
      if (template && mode === "overwrite") {
        plan.backedUp.push(`${rel}.bak`)
        plan.updated.push(rel)
        return
      }
      plan.skipped.push(rel)
      if (rel === `${wikiPath}/index.md` || rel.includes("/briefs/") || rel.startsWith(`${areaRoot}/`))
        plan.untouched.push(rel)
      return
    }
    plan.created.push(rel)
  }

  for (const dir of [
    stateDir,
    `${stateDir}/briefs`,
    `${stateDir}/sessions`,
    `${stateDir}/reports`,
    `${stateDir}/tasks`,
    `${stateDir}/worktrees`,
    "repos",
  ])
    await ensureDir(dir)

  await ensureFile(`${stateDir}/briefs/_template.md`, true)
  await ensureFile(`${stateDir}/sessions/_template.md`, true)

  if (await exists(path.join(home, wikiPath))) plan.skipped.push(`${wikiPath}/`)
  else plan.created.push(`${wikiPath}/`)
  await ensureFile(`${wikiPath}/index.md`, false)
  plan.untouched.push(`${wikiPath}/`)

  let sampleArea = false
  if (withAreas) {
    const names = await readdir(path.join(home, areaRoot)).catch(() => [] as string[])
    const areaFiles = names.filter((name) => name.endsWith(".md") && !name.startsWith("_"))
    if (areaFiles.length > 0) {
      plan.skipped.push(`${areaRoot}/ (${areaFiles.length} area file(s) already present)`)
      for (const name of areaFiles) plan.untouched.push(`${areaRoot}/${name}`)
    } else if (area === "keep") {
      plan.skipped.push(`${areaRoot}/ (sample area not written)`)
    } else {
      sampleArea = area !== "name"
      await ensureDir(areaRoot)
      const file = area === "name" && namedArea
        ? `${namedArea.replace(/[^a-z0-9-]+/gi, "-").replace(/^-|-$/g, "") || "area"}.md`
        : "billing.md"
      await ensureFile(`${areaRoot}/${file}`, false)
    }
  }

  const ignorePath = path.join(home, ".gitignore")
  const ignore = await readFile(ignorePath, "utf8").catch(() => "")
  const wanted = [...GITIGNORE_LINES, gitignoreEntry(stateDir)]
  const missing = wanted.filter((line) => !ignore.split(/\r?\n/).includes(line))
  if (missing.length) plan.created.push(`.gitignore (+ ${missing.join(", ")})`)
  else if (await exists(ignorePath)) plan.skipped.push(".gitignore")
  else plan.created.push(".gitignore")

  return { sampleArea, stateDir, wikiPath, areaRoot, withAreas }
}

async function planHomeAgents(
  home: string,
  cfg: Config | undefined,
  sampleArea: boolean,
  mode: InitMode,
  stateDir: string,
  plan: InitPlan,
) {
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const areaRoot = cfg?.areaRoot ?? "areas"
  const withAreas = cfg?.areas !== false
  const file = path.join(home, "AGENTS.md")
  const pointers = agentsPointers(wikiPath, stateDir)
  const areas = withAreas && sampleArea ? renderTemplate("init/areas-pointers.md", { areaRoot }) : ""
  if (!(await exists(file))) {
    plan.created.push("AGENTS.md")
    return
  }
  const text = await readFile(file, "utf8")
  let next = text
  let changed = false
  if (mode === "merge" || !text.includes("## Chief of staff")) {
    if (!text.includes("## Chief of staff")) {
      const merged = mergeChiefSection(next, pointers)
      next = merged.text
      if (merged.changed) changed = true
    } else if (mode === "merge") {
      const merged = mergeChiefSection(next, pointers)
      next = merged.text
      if (merged.changed) changed = true
    }
  }
  if (areas && !next.includes(`${areaRoot}/`) && !next.includes("## Areas")) changed = true
  if (changed) {
    if (mode === "merge" && text.includes("## Chief of staff")) plan.updated.push("AGENTS.md (pointers merged)")
    else plan.created.push("AGENTS.md (pointers appended)")
  } else plan.skipped.push("AGENTS.md")
}

async function planLocalAgents(dir: string, home: string | undefined, label: string, mode: InitMode, stateDir: string, plan: InitPlan) {
  const file = path.join(dir, "AGENTS.md")
  const section = localAgents(home, stateDir)
  if (!(await exists(file))) {
    plan.created.push(label)
    return
  }
  const text = await readFile(file, "utf8")
  if (text.includes(CHIEF_SECTION)) {
    if (mode === "merge") {
      const bullets = section.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("#"))
      const missing = bullets.filter((line) => !text.includes(line))
      if (missing.length) {
        plan.updated.push(`${label} (chief lines merged)`)
        return
      }
    }
    plan.skipped.push(label)
    return
  }
  plan.created.push(`${label} (chief of staff appended)`)
}

async function planDefaultAgent(dir: string, home: string | undefined, plan: InitPlan, names: readonly string[]) {
  const label = (rel: string) => shown(home, path.join(dir, rel))
  let chosen = names.includes("opencode.jsonc") ? "opencode.jsonc" : (names[0] ?? "opencode.jsonc")
  let present = false
  for (const rel of names) {
    if (await exists(path.join(dir, rel))) {
      chosen = rel
      present = true
      break
    }
  }
  if (!present) {
    plan.created.push(`${label(chosen)} (default_agent chief)`)
    return
  }
  const text = await readFile(path.join(dir, chosen), "utf8")
  if (!text.trim()) {
    plan.created.push(`${label(chosen)} (default_agent chief)`)
    return
  }
  const updated = withDefaultAgent(text)
  if (updated.unusable) {
    plan.notes.push(`Could not set default_agent in ${chosen}: it is not a JSON object, so it was left unchanged.`)
    return
  }
  if (!updated.changed) {
    plan.skipped.push(`${label(chosen)} (default_agent)`)
    return
  }
  plan.created.push(`${label(chosen)} (default_agent chief)`)
}

async function planAgents(
  agentsDir: string,
  cfg: Config,
  mode: InitMode,
  permissions: PermissionChoice,
  detection: InitPlan["detection"],
  plan: InitPlan,
) {
  const writeNew = permissions === "accept" || permissions === "strict"
  const detectionForWrite = permissions === "strict" ? strictDetection(detection) : detection
  const roles = rolePermissions(detectionForWrite, cfg)
  const wanted = plan.agents?.length ? new Set(plan.agents) : undefined
  const specs = (writeNew ? specsFromRoles(agentSpecs(cfg), roles) : agentSpecs(cfg)).filter((spec) => !wanted || wanted.has(spec.id))
  if (writeNew && mode === "skip")
    plan.notes.push("Mode skip prints the proposal and does not change permission rules on files that already exist.")
  if (!writeNew)
    plan.notes.push("Permissions were not written because this run was non-interactive. Pass --permissions accept, --permissions strict, or --yes.")

  for (const spec of specs) {
    const file = path.join(agentsDir, `${spec.id}.md`)
    if (!(await exists(file))) continue
    const existing = permissionsOf(await readFile(file, "utf8"))
    const diff = permissionDiff(existing, ruleLines(spec.permissions))
    if (diff.length) plan.notes.push(`Permission diff for ${spec.id}:\n${diff.join("\n")}`)
  }

  for (const spec of specs) {
    const file = path.join(agentsDir, `${spec.id}.md`)
    if (!(await exists(file))) {
      plan.created.push(file)
      continue
    }
    if (mode === "overwrite") {
      const existing = await readFile(file, "utf8")
      if (permissionsOf(existing).length && permissionsOf(existing).join("\n") !== permissionsOf(agentText(spec)).join("\n"))
        plan.notes.push(`Left the permissions block in ${path.basename(file)} unchanged.`)
      plan.backedUp.push(`${file}.bak`)
      plan.updated.push(file)
      plan.notes.push(`Overwrote ${path.basename(file)} (previous copy at ${path.basename(file)}.bak).`)
      continue
    }
    if (mode === "merge") {
      const existing = await readFile(file, "utf8")
      if (permissionsOf(existing).length) {
        plan.skipped.push(file)
        plan.notes.push(`Left the existing permissions block in ${path.basename(file)}. Merge does not rewrite it.`)
        continue
      }
      const merged = mergeAgentFrontmatter(existing, agentText(spec))
      if (merged.changed) {
        plan.updated.push(`${file} (+ ${merged.added.join(", ")})`)
        plan.notes.push(`Merged agent frontmatter into ${path.basename(file)}: ${merged.added.join(", ")}.`)
      } else plan.skipped.push(file)
      continue
    }
    plan.skipped.push(file)
  }

  if (!writeNew) return
  const configDir = plan.scope === "global" ? userConfigDir() : path.dirname(path.dirname(agentsDir))
  const names = plan.scope === "global" ? GLOBAL_CONFIG_FILES : CONFIG_FILES
  let configFile: string | undefined
  for (const rel of names) {
    const file = path.join(configDir, rel)
    if (await exists(file)) {
      configFile = file
      break
    }
  }
  if (!configFile) {
    plan.notes.push("No OpenCode config file was found, so the permissions block was not written.")
    return
  }
  const text = await readFile(configFile, "utf8").catch(() => "")
  if (!text.trim()) return
  const next = withPermissionsConfig(
    text,
    permissionsBlock(detectionForWrite, roles, permissions === "strict" ? "strict" : "detected"),
    true,
  )
  if (next.kept) plan.notes.push(`Left the existing permissions object in ${path.basename(configFile)} unchanged.`)
  else if (next.changed) plan.updated.push(`${path.basename(configFile)} (permissions)`)
}

/** Read the tree and the current files. The returned plan is what init would write. Nothing is written. */
export async function planInit(input: InitPlanInput): Promise<InitPlan> {
  const detected = await detectForInit(input.here, input.home, input.cfg)
  const detection = input.extraCommands?.length
    ? { ...detected, commands: { ...detected.commands, test: [...detected.commands.test, ...input.extraCommands] } }
    : detected
  const proposal = input.cfg ? proposalText(detection, rolePermissions(detection, input.cfg)) : detection.reason
  const plan: InitPlan = {
    detection,
    proposal,
    mode: input.mode,
    scope: input.scope,
    permissions: input.permissions,
    created: [],
    updated: [],
    backedUp: [],
    skipped: [],
    untouched: [],
    notes: [],
    agents: input.agents,
  }
  const stateDir = input.store?.stateDir || stateDirOf(input.cfg ?? { stateDir: "" })
  let sampleArea = false
  if (input.store) {
    const homePlan = await planHome(input.store, input.cfg, input.mode, plan, input.area, input.namedArea)
    sampleArea = homePlan.sampleArea
  } else {
    plan.notes.push("No home repo was found, so only this directory was initialised.")
  }

  if (input.scope === "local") {
    const agentsDir = path.join(input.here, ".opencode", "agents")
    if (input.home && input.home === input.here) {
      if (input.store) await planHomeAgents(input.here, input.cfg, sampleArea, input.mode, stateDir, plan)
    } else {
      await planLocalAgents(
        input.here,
        input.home,
        input.home ? shown(input.home, path.join(input.here, "AGENTS.md")) : "AGENTS.md",
        input.mode,
        stateDir,
        plan,
      )
    }
    await planDefaultAgent(input.here, input.home, plan, CONFIG_FILES)
    if (input.cfg) await planAgents(agentsDir, input.cfg, input.mode, input.permissions, detection, plan)
    else plan.notes.push(`Could not write agent definitions in ${agentsDir}: the plugin config was missing.`)
  } else {
    const dir = userConfigDir()
    const agentsDir = path.join(dir, "agents")
    await planLocalAgents(dir, input.home, path.join(dir, "AGENTS.md"), input.mode, stateDir, plan)
    await planDefaultAgent(dir, input.home, plan, GLOBAL_CONFIG_FILES)
    if (input.cfg) await planAgents(agentsDir, input.cfg, input.mode, input.permissions, detection, plan)
    else plan.notes.push(`Could not write agent definitions in ${agentsDir}: the plugin config was missing.`)
  }
  return plan
}

function lines(title: string, items: string[]) {
  if (!items.length) return `${title}: (none)`
  return `${title}: ${items.join(", ")}`
}

export function formatInitPlan(plan: InitPlan) {
  return [
    `Plan for mode ${plan.mode}, scope ${plan.scope}, permissions ${plan.permissions}.`,
    `Detection: ${plan.detection.status}.`,
    lines("Would create", plan.created),
    lines("Would update", plan.updated),
    lines("Would back up", plan.backedUp),
    lines("Would leave", plan.skipped),
    lines("Untouched", plan.untouched),
    ...plan.notes,
  ].join("\n")
}
