import { appendFile, copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { agentFile, agentSpecs } from "../agents/prompts.ts"
import { stateDirOf, type Config } from "../config/resolve.ts"
import {
  PERMISSION_FORM,
  agentText,
  modeKeepsPermissions,
  parseInitRequest,
  permissionChoiceOf,
  permissionDiff,
  permissionsBlock,
  ruleLines,
  specsFromRoles,
  strictDetection,
  writePermissionsConfig,
  type PermissionChoice,
} from "./permissions-write.ts"
import { SESSION_BRIEF_TEMPLATE } from "../store/sessions.ts"
import { exists, type Store } from "../store/paths.ts"
import { applyPermissions } from "./agents.ts"
import { formatInitPlan, planInit } from "./plan.ts"
import {
  answersOf,
  confirmForm,
  detectionSummary,
  installForm,
  projectForm,
  type WizardAnswers,
} from "./wizard.ts"
import type { FormDef } from "../tools/forms.ts"
import { emptyResult, type InitMode, type InitResult } from "./result.ts"
import { detectForInit } from "./permissions-write.ts"
import { ensureLocalAgents, initHome, writeHomeAgents } from "./skeleton.ts"

// Asked once per /chief-init, before default_agent and AGENTS.md are written. Confirming keeps local.
export const SCOPE_FORM = {
  title: "Install chief of staff locally or globally?",
  field: {
    key: "scope",
    type: "string" as const,
    title: "Where should default_agent and AGENTS.md be written?",
    description:
      "Local writes them in this repo, including .opencode/agents/chief.md, scout.md, worker.md, reviewer.md and pr-creator.md. Global writes them in your OpenCode user config, including agents/ there. Confirm, or leave this as local, to write only in this repo.",
    default: "local",
    options: [
      {
        value: "local",
        label: "This repo",
        description: "This repo's opencode.jsonc, AGENTS.md, and .opencode/agents/chief.md, scout.md, worker.md and reviewer.md.",
      },
      {
        value: "global",
        label: "OpenCode user config",
        description: "Your OpenCode user config: opencode.jsonc, AGENTS.md, and agents/chief.md, scout.md, worker.md and reviewer.md.",
      },
    ],
  },
}

export type ScopeChoice = "local" | "global" | "cancel"

export const INIT_MODE_HELP = [
  "Re-run modes (pass as the command argument):",
  "  /chief-init skip — leave existing files as they are; create only what is missing (safe default).",
  "  /chief-init merge — add missing sections, keys, lines and agent frontmatter fields; never rewrite user edits.",
  "  /chief-init overwrite — replace agent files and templates with the latest versions after writing a `.bak` copy; never touches wiki, areas or briefs.",
].join("\n")

// A blank answer, or a plain confirmation, stays local. Only an explicit global choice leaves this repo.
export function scopeOf(value: unknown): "local" | "global" {
  const text = String(value ?? "").trim().toLowerCase()
  if (text === "global" || text === "user") return "global"
  return "local"
}

/** Parse `/chief-init <mode>` from the command prompt text. Empty means the safe skip default. */
export function parseInitMode(text: unknown): { mode?: InitMode; error?: string } {
  const raw = String(text ?? "").trim().toLowerCase()
  if (!raw) return {}
  const tokens = raw.split(/\s+/).filter(Boolean)
  let candidate = tokens[0] ?? ""
  if (candidate.startsWith("--mode=") || candidate.startsWith("mode="))
    candidate = candidate.slice(candidate.indexOf("=") + 1)
  else if (candidate === "--mode" || candidate === "mode")
    candidate = tokens[1] ?? ""
  if (!candidate) return {}
  if (candidate === "skip" || candidate === "merge" || candidate === "overwrite")
    return { mode: candidate }
  return {
    error:
      `Unknown /chief-init mode "${candidate}". Use skip, merge, or overwrite.\n${INIT_MODE_HELP}`,
  }
}

// OpenCode's user config directory. Matches @opencode/util roots("opencode").config.
export function userConfigDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.join(base, "opencode")
}

const CONFIG_FILES = [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"]
const DEFAULT_CONFIG = `{
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "chief"
}
`

// Adds "default_agent": "chief" when the key is absent. An existing value is left as it is, so a later
// /chief-init does not replace an agent the repo already names. A file that is not an object is left alone.
function withDefaultAgent(text: string): { text: string; changed: boolean; unusable: boolean } {
  if (/"default_agent"\s*:/.test(text)) return { text, changed: false, unusable: false }
  const brace = text.indexOf("{")
  if (brace < 0) return { text, changed: false, unusable: true }
  return { text: `${text.slice(0, brace + 1)}\n  "default_agent": "chief",${text.slice(brace + 1)}`, changed: true, unusable: false }
}

const AREAS_POINTERS = `## Areas

List areas here; each \`areas/<name>.md\` file holds YAML front matter (\`repos:\`) plus free prose (progressive disclosure).

- billing — see \`areas/billing.md\`
`

const AREA_TEMPLATE = `---
repos:
  - name: payments-api
    path: repos/payments-api
    clone: https://github.com/example/payments-api.git
    branch: main
    notes: read its AGENTS.md first
---

# Billing

Repos in this area. The YAML front matter above is what the plugin reads; keep prose for people below.
`

export type { InitMode, InitResult } from "./result.ts"
export { mergeChiefSection, initHome, type InitHomeOptions } from "./skeleton.ts"
export { mergeAgentFrontmatter } from "./agents.ts"

export function formatInit(result: InitResult) {
  const stateDir = result.stateDir || ".chief"
  const mode = result.mode ?? "skip"
  const already = result.created.length === 0 && result.updated.length === 0 && result.skipped.length > 0
  const headline = already
    ? mode === "skip"
      ? "Chief of staff home already initialised — nothing new was created (idempotent re-run, mode skip)."
      : `Chief of staff home already initialised — nothing changed under mode ${mode}.`
    : mode === "skip"
      ? "Chief of staff home initialised."
      : `Chief of staff home initialised (mode ${mode}).`
  return [
    headline,
    result.created.length ? `Created: ${result.created.join(", ")}` : "Created: (nothing new)",
    result.updated.length ? `Updated: ${result.updated.join(", ")}` : undefined,
    result.backedUp.length ? `Backed up: ${result.backedUp.join(", ")}` : undefined,
    result.skipped.length ? `Already present: ${result.skipped.join(", ")}` : undefined,
    ...result.notes,
    result.modeGuidance ? INIT_MODE_HELP : undefined,
    `Next: call brief_ensure for this chief session (pattern in ${stateDir}/sessions/_template.md), then task_open. Do not write new ${stateDir}/briefs/<id>.md files; call brief_migrate if open legacy briefs remain. Fill in each area file's repos: front matter (or clone each sub-repo under repos/), and set the four github-copilot tier aliases. Profile routing is the default, on the balanced profile: start the chief session on github-copilot/tier-strong. Set models.routing to "tiers" to keep the label table. The default agent is chief.`,
  ].filter(Boolean).join("\n")
}

function shown(home: string | undefined, file: string) {
  if (!home) return file
  const rel = path.relative(home, file)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return file
  return rel.split(path.sep).join("/")
}

// default_agent in an OpenCode config directory. A .opencode config wins over one at the root when those names are listed.
async function setDefaultAgentFile(dir: string, home: string | undefined, result: InitResult, names: readonly string[] = CONFIG_FILES) {
  const label = (rel: string) => shown(home, path.join(dir, rel))
  // No config yet: create opencode.jsonc. An existing .opencode config is the one OpenCode uses, so edit that instead.
  let chosen = names.includes("opencode.jsonc") ? "opencode.jsonc" : (names[0] ?? "opencode.jsonc")
  let present = false
  for (const rel of names) {
    if (await exists(path.join(dir, rel))) {
      chosen = rel
      present = true
      break
    }
  }
  const file = path.join(dir, chosen)
  try {
    if (!present) {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, DEFAULT_CONFIG)
      result.created.push(`${label(chosen)} (default_agent chief)`)
      return
    }
    const text = await readFile(file, "utf8")
    if (!text.trim()) {
      await writeFile(file, DEFAULT_CONFIG)
      result.created.push(`${label(chosen)} (default_agent chief)`)
      return
    }
    const updated = withDefaultAgent(text)
    if (updated.unusable) {
      result.notes.push(`Could not set default_agent in ${chosen}: it is not a JSON object, so it was left unchanged.`)
      return
    }
    if (!updated.changed) {
      result.skipped.push(`${label(chosen)} (default_agent)`)
      return
    }
    // merge and skip both only insert a missing key; overwrite never replaces an existing default_agent value.
    await writeFile(file, updated.text.endsWith("\n") ? updated.text : `${updated.text}\n`)
    result.created.push(`${label(chosen)} (default_agent chief)`)
  } catch (error) {
    result.notes.push(`Could not set default_agent in ${chosen}: ${error instanceof Error ? error.message : String(error)}`)
  }
}


async function activate(setDefault: () => Promise<void>, result: InitResult) {
  try {
    await setDefault()
    result.notes.push("The running default agent is now chief.")
  } catch (error) {
    result.notes.push(`Could not switch the running default agent to chief (${error instanceof Error ? error.message : String(error)}).`)
  }
}

// Home skeleton when the agency home is known. default_agent and AGENTS.md follow the scope answer.
export async function initAt(
  here: string,
  store: Store | undefined,
  cfg: Config | undefined,
  setDefault: () => Promise<void>,
  ask: (sessionID: string) => Promise<ScopeChoice>,
  sessionID: string,
  mode: InitMode = "skip",
  opts?: {
    modeExplicit?: boolean
    permissions?: PermissionChoice
    askPermissions?: (sessionID: string) => Promise<PermissionChoice | "cancel">
    configDir?: string
    progress?: (text: string) => Promise<void>
    scopeChoice?: ScopeChoice
    agents?: string[]
    area?: "sample" | "keep" | "name"
    namedArea?: { name: string; repo: string; path: string; clone: string }
    skipDetectNotice?: boolean
    extraCommands?: string[]
  },
): Promise<InitResult> {
  const stateDir = store?.stateDir || stateDirOf(cfg ?? { stateDir: "" })
  await opts?.progress?.("Writing the home skeleton.")
  const ready = store
    ? await initHome(store, { ...cfg, mode, area: opts?.area, namedArea: opts?.namedArea })
    : { ...emptyResult(mode, stateDir), notes: ["No home repo was found, so only this directory was initialised."], sampleArea: false }
  const result: InitResult = ready
  result.stateDir ??= stateDir
  result.mode = mode
  const home = store?.home
  let scope: ScopeChoice
  if (opts?.scopeChoice) scope = opts.scopeChoice
  else {
    try {
      await opts?.progress?.("Asking where to install chief of staff. The form defaults to this repo.")
      scope = await ask(sessionID)
    } catch (error) {
      scope = "local"
      const reason = error instanceof Error ? error.message : String(error)
      result.notes.push(`Could not ask where to install (${reason}). This repo was used.`)
      await opts?.progress?.(`Could not ask where to install (${reason}). Using this repo.`)
    }
  }
  switch (scope) {
    case "cancel":
      result.notes.push("Left default_agent and AGENTS.md unwritten. Confirm the form to install them in this repo, or choose the OpenCode user config.")
      break
    case "local": {
      const agentsDir = path.join(here, ".opencode", "agents")
      await opts?.progress?.("Writing agent files in this repo.")
      if (home && home === here) await writeHomeAgents(here, cfg, ready.sampleArea, result)
      else await ensureLocalAgents(here, home, home ? shown(home, path.join(here, "AGENTS.md")) : "AGENTS.md", result, stateDir)
      await setDefaultAgentFile(here, home, result)
      if (cfg) await applyPermissions(here, home, here, agentsDir, cfg, result, mode, sessionID, opts)
      else result.notes.push(`Could not write agent definitions in ${agentsDir}: the plugin config was missing.`)
      const where = home ? shown(home, agentsDir) : agentsDir
      result.notes.push(`Installed locally in this repo. default_agent and AGENTS.md are in this repo, and agent definitions are in ${where}.`)
      await activate(setDefault, result)
      break
    }
    case "global": {
      const dir = userConfigDir()
      const agentsDir = path.join(dir, "agents")
      await opts?.progress?.("Writing agent files in the OpenCode user config.")
      await ensureLocalAgents(dir, home, path.join(dir, "AGENTS.md"), result, stateDir)
      await setDefaultAgentFile(dir, home, result, ["opencode.jsonc", "opencode.json"])
      if (cfg) await applyPermissions(here, home, dir, agentsDir, cfg, result, mode, sessionID, opts)
      else result.notes.push(`Could not write agent definitions in ${agentsDir}: the plugin config was missing.`)
      result.notes.push(`Installed globally in ${dir}. default_agent and AGENTS.md are in that directory, and agent definitions are in ${agentsDir}.`)
      await activate(setDefault, result)
      break
    }
    default: {
      const never: never = scope
      throw new Error(never)
    }
  }
  if (!opts?.modeExplicit && result.skipped.length > 0) result.modeGuidance = true
  return result
}

export async function writeWizardOptions(here: string, answers: WizardAnswers, result: InitResult) {
  const names = [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"]
  let file: string | undefined
  for (const rel of names) {
    if (await exists(path.join(here, rel))) {
      file = path.join(here, rel)
      break
    }
  }
  if (!file) return
  const text = await readFile(file, "utf8")
  const options = /"options"\s*:\s*\{/.exec(text)
  const wantsWrite = answers.profile !== "keep"
    || (answers.repos && answers.repos !== "repos")
    || (answers.worktree && answers.worktree !== "{repo}.wt/{task}")
  if (!options) {
    if (wantsWrite) result.notes.push("Profile and path choices were not written because the plugin options object is absent.")
    return
  }
  let next = text
  const insertGroupKey = (group: string, key: string, encoded: string) => {
    const groupMatch = new RegExp(`"${group}"\\s*:\\s*\\{`).exec(next)
    if (groupMatch) {
      const body = next.slice(groupMatch.index)
      if (new RegExp(`"${key}"\\s*:`).test(body.slice(0, body.indexOf("}") + 1))) return
      const brace = next.indexOf("{", groupMatch.index)
      next = `${next.slice(0, brace + 1)}\n        "${key}": ${encoded},${next.slice(brace + 1)}`
      result.created.push(`${path.basename(file!)} (${group}.${key})`)
      return
    }
    const brace = next.indexOf("{", options.index)
    next = `${next.slice(0, brace + 1)}\n      "${group}": { "${key}": ${encoded} },${next.slice(brace + 1)}`
    result.created.push(`${path.basename(file!)} (${group}.${key})`)
  }
  if (answers.profile !== "keep") insertGroupKey("models", "profile", JSON.stringify(answers.profile))
  if (answers.repos && answers.repos !== "repos") insertGroupKey("paths", "repos", JSON.stringify(answers.repos))
  if (answers.worktree && answers.worktree !== "{repo}.wt/{task}") insertGroupKey("paths", "worktree", JSON.stringify(answers.worktree))
  if (!answers.agents.includes("pr-creator")) {
    const agentsGroup = /"agents"\s*:\s*\{/.exec(next)
    const agentsBody = agentsGroup ? next.slice(agentsGroup.index, next.indexOf("}", agentsGroup.index) + 1) : ""
    if (!/"prCreator"\s*:/.test(agentsBody) && !/"prCreator"\s*:/.test(next)) insertGroupKey("agents", "prCreator", "false")
  }
  if (next !== text) await writeFile(file, next.endsWith("\n") ? next : `${next}\n`)
}

export type CommandDelivery = "steer" | "queue"
export type CommandSay = (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>

export function initCommand(
  here: string,
  store: Store | undefined,
  say: CommandSay,
  setDefault: () => Promise<void>,
  ask: (sessionID: string) => Promise<ScopeChoice>,
  cfg?: Config,
  askPermissions?: (sessionID: string) => Promise<PermissionChoice | "cancel">,
  note: CommandSay = say,
  askWizard?: (sessionID: string, form: FormDef) => Promise<{ kind: "answered"; answer: Record<string, unknown> } | { kind: "cancelled" }>,
) {
  const wikiPath = cfg?.wikiPath ?? "wiki"
  const stateDir = stateDirOf(cfg ?? { stateDir: "" })
  return {
    name: "chief-init",
    description:
      `Create the home-repo skeleton: ${stateDir}/ (including ${stateDir}/briefs/_template.md), ${wikiPath}/, and gitignore entries for ${stateDir}/ and repos/`
      + (cfg?.areas !== false ? `, and an ${cfg?.areaRoot ?? "areas"}/ template when no area files exist yet` : "")
      + ". Asks whether default_agent, AGENTS.md and the agent files go in this repo (the default if you confirm) or in the OpenCode user config. Local writes .opencode/agents/."
      + " Re-run modes: skip (default — create only what is missing), merge (add missing sections/keys/lines and agent frontmatter), overwrite (replace agent files and templates after `.bak`; never wiki/areas/briefs)."
      + " Pass the mode as the argument, for example `/chief-init merge`.",
    // OpenCode passes delivery from the slash/command invocation; synthetic must forward it or the reply is silent.
    execute: async (input: { sessionID: string; delivery?: CommandDelivery; prompt?: { text?: string } }) => {
      const delivery = input.delivery
      try {
        await note(input.sessionID, "Starting /chief-init.", delivery)
        const parsed = parseInitRequest(input.prompt?.text)
        if (parsed.error) {
          await say(input.sessionID, parsed.error, delivery)
          return
        }
        if (parsed.dryRun && !parsed.ask) {
          await note(input.sessionID, "Detecting the project. A dry run writes nothing.", delivery)
          const plan = await planInit({
            here,
            home: store?.home,
            store,
            cfg,
            mode: parsed.mode ?? "skip",
            scope: parsed.scope ?? "local",
            permissions: parsed.permissions ?? "keep",
            agents: parsed.agents,
            area: parsed.area,
            namedArea: parsed.namedArea?.name,
          })
          await say(input.sessionID, `Dry run. Nothing was written.\n${plan.proposal}\n${formatInitPlan(plan)}`, delivery)
          return
        }
        if (parsed.noAsk && !parsed.permissions) {
          await say(input.sessionID, "chief-init --no-ask needs --permissions accept, strict, or keep. Nothing was written.", delivery)
          return
        }
        const mode = parsed.mode ?? "skip"
        const choiceFlags = Boolean(parsed.ecosystem || parsed.agents || parsed.profile || parsed.area || parsed.repos || parsed.worktree)
        const flagged = Boolean(parsed.yes || parsed.noAsk || parsed.permissions || parsed.scope || (choiceFlags && parsed.permissions))
        if ((!flagged || parsed.ask) && askWizard && (!parsed.dryRun || parsed.ask)) {
          await note(input.sessionID, "Detecting the project before any write.", delivery)
          const detection = await detectForInit(here, store?.home, cfg)
          await note(input.sessionID, detectionSummary(detection), delivery)
          const stopped = async (reason: string) => {
            await say(input.sessionID, `${reason} Nothing was written. Repeat the safe defaults with /chief-init --no-ask --permissions keep --scope local.`, delivery)
          }
          let projectAnswer: Record<string, unknown>
          let installAnswer: Record<string, unknown>
          let confirmAnswer: Record<string, unknown>
          try {
            await note(input.sessionID, "Asking to confirm the detected project. Permissions default to keep.", delivery)
            const project = await askWizard(input.sessionID, projectForm(detection))
            if (project.kind === "cancelled") {
              await stopped("The project form was cancelled.")
              return
            }
            projectAnswer = project.answer
            const areaRoot = cfg?.areaRoot ?? "areas"
            const names = store ? await readdir(path.join(store.home, areaRoot)).catch(() => [] as string[]) : []
            const areasExist = names.some((name) => name.endsWith(".md") && !name.startsWith("_"))
            await note(input.sessionID, "Asking where and what to install. Scope defaults to this repo.", delivery)
            const install = await askWizard(input.sessionID, installForm(cfg, mode, areasExist))
            if (install.kind === "cancelled") {
              await stopped("The install form was cancelled.")
              return
            }
            installAnswer = install.answer
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            await stopped(`Could not show the init forms (${reason}).`)
            return
          }
          const draft = answersOf(projectAnswer, installAnswer, { confirm: "write" }, cfg, mode)
          await note(input.sessionID, "Building the file plan. Nothing has been written.", delivery)
          const plan = await planInit({
            here,
            home: store?.home,
            store,
            cfg,
            mode: draft.mode,
            scope: draft.scope,
            permissions: draft.permissions,
            agents: draft.agents,
            area: draft.area,
            namedArea: draft.area === "name" ? draft.areaName : undefined,
            extraCommands: draft.ecosystem === "edit" ? draft.extraCommands : undefined,
          })
          const preview = draft.showRules ? `${plan.proposal}\n${formatInitPlan(plan)}` : formatInitPlan(plan)
          await note(input.sessionID, preview, delivery)
          if (parsed.dryRun) {
            await say(input.sessionID, `Dry run. Nothing was written.\n${preview}`, delivery)
            return
          }
          const changesExisting = plan.updated.length > 0 || plan.backedUp.length > 0
          try {
            await note(input.sessionID, "Asking whether to write this install.", delivery)
            const confirm = await askWizard(input.sessionID, confirmForm(changesExisting))
            if (confirm.kind === "cancelled") {
              await stopped("The confirm form was cancelled.")
              return
            }
            confirmAnswer = confirm.answer
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            await stopped(`Could not confirm the install (${reason}).`)
            return
          }
          const answers = answersOf(projectAnswer, installAnswer, confirmAnswer, cfg, mode)
          if (answers.confirm !== "write") {
            await stopped("The install was not confirmed.")
            return
          }
          await note(input.sessionID, "Writing the confirmed install.", delivery)
          const result = await initAt(here, store, cfg, setDefault, async () => answers.scope, input.sessionID, answers.mode, {
            modeExplicit: parsed.modeExplicit || answers.mode !== "skip",
            permissions: answers.permissions,
            scopeChoice: answers.scope,
            agents: answers.agents,
            area: answers.area,
            namedArea: answers.area === "name"
              ? { name: answers.areaName, repo: answers.repoName, path: answers.clonePath, clone: answers.cloneUrl }
              : undefined,
            skipDetectNotice: true,
            extraCommands: answers.ecosystem === "edit" ? answers.extraCommands : undefined,
            progress: (text) => note(input.sessionID, text, delivery),
          })
          const optionsRoot = answers.scope === "global" ? userConfigDir() : here
          await writeWizardOptions(optionsRoot, answers, result)
          if (answers.permissions === "keep") result.notes.unshift("Keeping the current permission rules.")
          await say(input.sessionID, formatInit(result), delivery)
          return
        }
        const scopeAsk = parsed.scope
          ? async () => parsed.scope as ScopeChoice
          : ask
        const interactive = !parsed.noAsk && !parsed.permissions
        const result = await initAt(here, store, cfg, setDefault, scopeAsk, input.sessionID, mode, {
          modeExplicit: parsed.modeExplicit,
          permissions: parsed.ecosystem === "strict" && parsed.permissions === "accept" ? "strict" : parsed.permissions,
          agents: parsed.agents,
          area: parsed.area,
          namedArea: parsed.namedArea,
          askPermissions: interactive ? askPermissions : undefined,
          progress: (text) => {
            if (parsed.scope && text.startsWith("Asking where to install"))
              return note(
                input.sessionID,
                parsed.scope === "global" ? "Installing in the OpenCode user config." : "Installing in this repo.",
                delivery,
              )
            return note(input.sessionID, text, delivery)
          },
        })
        if (choiceFlags) {
          const optionsRoot = (parsed.scope ?? "local") === "global" ? userConfigDir() : here
          await writeWizardOptions(optionsRoot, {
            ecosystem: parsed.ecosystem ?? "accept",
            extraCommands: [],
            permissions: parsed.permissions ?? "keep",
            showRules: false,
            scope: parsed.scope ?? "local",
            mode,
            agents: parsed.agents ?? ["chief", "scout", "worker", "reviewer", "pr-creator"],
            profile: parsed.profile ?? "keep",
            area: parsed.area ?? "sample",
            areaName: parsed.namedArea?.name ?? "",
            repoName: parsed.namedArea?.repo ?? "",
            clonePath: parsed.namedArea?.path ?? "",
            cloneUrl: parsed.namedArea?.clone ?? "",
            repos: parsed.repos ?? "repos",
            worktree: parsed.worktree ?? "{repo}.wt/{task}",
            confirm: "write",
          }, result)
        }
        await say(input.sessionID, formatInit(result), delivery)
      } catch (error) {
        await say(
          input.sessionID,
          `chief-init failed: ${error instanceof Error ? error.message : String(error)}`,
          delivery,
        )
      }
    },
  }
}
