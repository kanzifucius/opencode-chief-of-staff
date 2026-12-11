import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { agentFile, agentSpecs } from "./agents.ts"
import { stateDirOf, type Config } from "./config.ts"
import { SESSION_BRIEF_TEMPLATE } from "./sessions.ts"
import { exists, fromHome, type Store } from "./state.ts"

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

// A blank answer, or a plain confirmation, stays local. Only an explicit global choice leaves this repo.
export function scopeOf(value: unknown): "local" | "global" {
  const text = String(value ?? "").trim().toLowerCase()
  if (text === "global" || text === "user") return "global"
  return "local"
}

// OpenCode's user config directory. Matches @opencode/util roots("opencode").config.
export function userConfigDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
  return path.join(base, "opencode")
}

const WIKI_INDEX = `# Wiki

Long-lived knowledge for this home repo. One page per thing. Date each claim and cite \`repo@commit\`. Supersede rather than overwrite.

## Index

- (add pages here)
`

const BRIEF_TEMPLATE = `# <id> <title>

Goal: the outcome and why it matters, in a paragraph.
Pointers: files to read. Paths, not pasted content.
Scope: what may change, and what must not. Note high stakes when a mistake is costly (production, auth, payments, secrets, schema, irreversible); record that with task_stakes on the task.

Done when: the commands that must pass (for example \`npm test\`)

## Phases
- [ ] optional: when the change should be one phase per worker session
- [ ] …

An [impl] or [review] needs Goal:, Scope:, and a Done when: line that names at least one runnable check.
When ## Phases has more than one open item, each [impl/*] must name one phase (phase N or phase <name>).
The <id> is the stable key from task_open (readable slug, optionally work-item prefixed). Do not rename it once this file exists.
Legacy per-task briefs under briefs/<id>.md remain valid until migration; prefer a session brief under sessions/<sessionID>.md (see sessions/_template.md).
`

function agentsPointers(wikiPath: string, stateDir: string) {
  return `## Chief of staff layout

- The default agent is \`chief\` (chief of staff). It coordinates; it does not implement.
- \`${stateDir}/\` — work in flight: session briefs, tasks, legacy briefs, reports and worktrees (gitignored)
- \`${wikiPath}/\` — long-lived notes (see \`${wikiPath}/index.md\`)
- \`repos/\` — gitignored sub-repo clones and their task worktrees
`
}

// Written into the repo where /chief-init actually runs, when that is not the home repo.
function localAgents(home: string | undefined, stateDir: string) {
  const where = home
    ? ` The agency home is \`${home}\`. Briefs, reports and task files are in that repo under \`${stateDir}/\`.`
    : ""
  return `## Chief of staff

This repository is worked through the chief of staff. The default agent is chief: it triages, delegates and tracks status, and it does not implement.${where} Keep this file's other instructions; the chief reads them when a task touches this repo.
`
}

const CHIEF_SECTION = "## Chief of staff\n"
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

const GITIGNORE_LINES = ["repos/", ".opencode/node_modules/"]

function gitignoreEntry(stateDir: string) {
  const rel = stateDir.replace(/\\/g, "/").replace(/\/$/, "") || ".chief"
  return `${rel}/`
}

export type InitResult = { created: string[]; skipped: string[]; notes: string[]; stateDir?: string }

// Creates the home-repo skeleton the pattern expects. Never overwrites a file that already has content.
// Skips the sample area file when area files already exist, and uses wikiPath instead of always creating wiki/.
export async function initHome(store: Store, cfg?: Pick<Config, "areas" | "areaRoot" | "wikiPath" | "stateDir">): Promise<InitResult & { sampleArea: boolean }> {
  const created: string[] = []
  const skipped: string[] = []
  const notes: string[] = []
  const home = store.home
  const withAreas = cfg?.areas !== false
  const areaRoot = cfg?.areaRoot ?? "areas"
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const stateDir = store.stateDir || stateDirOf(cfg ?? { stateDir: "" })

  const ensureDir = async (rel: string) => {
    const dir = path.join(home, rel)
    if (await exists(dir)) skipped.push(`${rel}/`)
    else {
      await mkdir(dir, { recursive: true })
      created.push(`${rel}/`)
    }
  }

  const ensureFile = async (rel: string, content: string) => {
    const file = path.join(home, rel)
    if (await exists(file)) {
      skipped.push(rel)
      return readFile(file, "utf8")
    }
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content.endsWith("\n") ? content : content + "\n")
    created.push(rel)
    return content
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

  await ensureFile(`${stateDir}/briefs/_template.md`, BRIEF_TEMPLATE)
  await ensureFile(`${stateDir}/sessions/_template.md`, SESSION_BRIEF_TEMPLATE)

  if (await exists(path.join(home, wikiPath))) skipped.push(`${wikiPath}/`)
  else await ensureDir(wikiPath)
  await ensureFile(path.join(wikiPath, "index.md"), WIKI_INDEX)

  let areasExist = false
  if (withAreas) {
    const names = await readdir(path.join(home, areaRoot)).catch(() => [] as string[])
    const areaFiles = names.filter((name) => name.endsWith(".md") && !name.startsWith("_"))
    areasExist = areaFiles.length > 0
    if (areasExist) skipped.push(`${areaRoot}/ (${areaFiles.length} area file(s) already present)`)
    else {
      await ensureDir(areaRoot)
      await ensureFile(path.join(areaRoot, "billing.md"), AREA_TEMPLATE)
    }
  }

  const ignorePath = path.join(home, ".gitignore")
  const ignore = await readFile(ignorePath, "utf8").catch(() => "")
  const wanted = [...GITIGNORE_LINES, gitignoreEntry(stateDir)]
  const missing = wanted.filter((line) => !ignore.split(/\r?\n/).includes(line))
  if (missing.length) {
    await appendFile(ignorePath, `${ignore && !ignore.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`)
    created.push(`.gitignore (+ ${missing.join(", ")})`)
  } else if (await exists(ignorePath)) skipped.push(".gitignore")
  else {
    await writeFile(ignorePath, `${wanted.join("\n")}\n`)
    created.push(".gitignore")
  }

  return { created, skipped, notes, stateDir, sampleArea: withAreas && !areasExist }
}

export function formatInit(result: InitResult) {
  const stateDir = result.stateDir || ".chief"
  const already = result.created.length === 0 && result.skipped.length > 0
  return [
    already
      ? "Chief of staff home already initialised — nothing new was created (idempotent re-run)."
      : "Chief of staff home initialised.",
    result.created.length ? `Created: ${result.created.join(", ")}` : "Created: (nothing new)",
    result.skipped.length ? `Already present: ${result.skipped.join(", ")}` : undefined,
    ...result.notes,
    `Next: call brief_ensure for this chief session (pattern in ${stateDir}/sessions/_template.md), then task_open. Do not write new ${stateDir}/briefs/<id>.md files; call brief_migrate if open legacy briefs remain. Fill in each area file's repos: front matter (or clone each sub-repo under repos/), and set the four tier aliases. The default agent is chief.`,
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
    await writeFile(file, updated.text.endsWith("\n") ? updated.text : `${updated.text}\n`)
    result.created.push(`${label(chosen)} (default_agent chief)`)
  } catch (error) {
    result.notes.push(`Could not set default_agent in ${chosen}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// The home repo's AGENTS.md: layout pointers, and the sample area list only when this init created it.
async function writeHomeAgents(home: string, cfg: Pick<Config, "areas" | "areaRoot" | "wikiPath" | "stateDir"> | undefined, sampleArea: boolean, result: InitResult) {
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const stateDir = result.stateDir || stateDirOf(cfg ?? { stateDir: "" })
  const areaRoot = cfg?.areaRoot ?? "areas"
  const withAreas = cfg?.areas !== false
  const file = path.join(home, "AGENTS.md")
  const pointers = agentsPointers(wikiPath, stateDir)
  const areas = withAreas && sampleArea ? AREAS_POINTERS.replace(/areas\//g, `${areaRoot}/`) : ""
  try {
    if (!(await exists(file))) {
      await writeFile(file, `# Home repo\n\n${pointers}\n${areas ? areas + "\n" : ""}`)
      result.created.push("AGENTS.md")
      return
    }
    const text = await readFile(file, "utf8")
    let changed = false
    // The Chief of staff section is created once. A later run does not rewrite it or append a second copy.
    if (!text.includes("## Chief of staff")) {
      await appendFile(file, `\n${pointers}\n`)
      changed = true
      result.notes.push(`Appended the ${stateDir}/ and ${wikiPath}/ pointers to AGENTS.md.`)
    }
    if (areas && !text.includes(`${areaRoot}/`) && !text.includes("## Areas")) {
      await appendFile(file, `\n${areas}\n`)
      changed = true
      result.notes.push(`Appended the ${areaRoot}/ pointers to AGENTS.md.`)
    }
    if (changed) result.created.push("AGENTS.md (pointers appended)")
    else result.skipped.push("AGENTS.md")
  } catch (error) {
    result.notes.push(`Could not write AGENTS.md: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// AGENTS.md for a sub-repo or the user config. Never replaces an existing file.
async function ensureLocalAgents(dir: string, home: string | undefined, label: string, result: InitResult, stateDir: string) {
  const file = path.join(dir, "AGENTS.md")
  const section = localAgents(home, stateDir)
  try {
    if (!(await exists(file))) {
      const body = `# Repository\n\n${section}`
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, body.endsWith("\n") ? body : `${body}\n`)
      result.created.push(label)
      return
    }
    const text = await readFile(file, "utf8")
    if (text.includes(CHIEF_SECTION)) {
      result.skipped.push(label)
      return
    }
    await appendFile(file, `${text.endsWith("\n") ? "" : "\n"}\n${section}`)
    result.created.push(`${label} (chief of staff appended)`)
  } catch (error) {
    result.notes.push(`Could not write ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// chief.md, scout.md, worker.md and reviewer.md. An existing file is left as it is.
async function writeAgentDefinitions(folder: string, cfg: Config, result: InitResult) {
  await mkdir(folder, { recursive: true })
  for (const spec of agentSpecs(cfg)) {
    const file = path.join(folder, `${spec.id}.md`)
    if (await exists(file)) {
      result.skipped.push(file)
      continue
    }
    await writeFile(file, agentFile(spec))
    result.created.push(file)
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
): Promise<InitResult> {
  const stateDir = store?.stateDir || stateDirOf(cfg ?? { stateDir: "" })
  const ready = store
    ? await initHome(store, cfg)
    : { created: [] as string[], skipped: [] as string[], notes: ["No home repo was found, so only this directory was initialised."], sampleArea: false, stateDir }
  const result: InitResult = ready
  result.stateDir ??= stateDir
  const home = store?.home
  let scope: ScopeChoice
  try {
    scope = await ask(sessionID)
  } catch (error) {
    scope = "local"
    result.notes.push(`Could not ask where to install (${error instanceof Error ? error.message : String(error)}). This repo was used.`)
  }
  switch (scope) {
    case "cancel":
      result.notes.push("Left default_agent and AGENTS.md unwritten. Confirm the form to install them in this repo, or choose the OpenCode user config.")
      break
    case "local": {
      const agentsDir = path.join(here, ".opencode", "agents")
      if (home && home === here) await writeHomeAgents(here, cfg, ready.sampleArea, result)
      else await ensureLocalAgents(here, home, home ? shown(home, path.join(here, "AGENTS.md")) : "AGENTS.md", result, stateDir)
      await setDefaultAgentFile(here, home, result)
      if (cfg) await writeAgentDefinitions(agentsDir, cfg, result)
      else result.notes.push(`Could not write agent definitions in ${agentsDir}: the plugin config was missing.`)
      const where = home ? shown(home, agentsDir) : agentsDir
      result.notes.push(`Installed locally in this repo. default_agent and AGENTS.md are in this repo, and agent definitions are in ${where}.`)
      await activate(setDefault, result)
      break
    }
    case "global": {
      const dir = userConfigDir()
      const agentsDir = path.join(dir, "agents")
      await ensureLocalAgents(dir, home, path.join(dir, "AGENTS.md"), result, stateDir)
      await setDefaultAgentFile(dir, home, result, ["opencode.jsonc", "opencode.json"])
      if (cfg) await writeAgentDefinitions(agentsDir, cfg, result)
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
  return result
}

export type CommandDelivery = "steer" | "queue"

export function initCommand(
  here: string,
  store: Store | undefined,
  say: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>,
  setDefault: () => Promise<void>,
  ask: (sessionID: string) => Promise<ScopeChoice>,
  cfg?: Config,
) {
  const wikiPath = cfg?.wikiPath ?? "wiki"
  const stateDir = stateDirOf(cfg ?? { stateDir: "" })
  return {
    name: "chief-init",
    description:
      `Create the home-repo skeleton: ${stateDir}/ (including ${stateDir}/briefs/_template.md), ${wikiPath}/, and gitignore entries for ${stateDir}/ and repos/`
      + (cfg?.areas !== false ? `, and an ${cfg?.areaRoot ?? "areas"}/ template when no area files exist yet` : "")
      + ". Asks whether default_agent, AGENTS.md and the agent files go in this repo (the default if you confirm) or in the OpenCode user config. Local writes .opencode/agents/. A later run creates only what is missing: it leaves existing agent files, an existing default_agent, and an existing Chief of staff section.",
    // OpenCode passes delivery from the slash/command invocation; synthetic must forward it or the reply is silent.
    execute: async (input: { sessionID: string; delivery?: CommandDelivery }) => {
      const delivery = input.delivery
      try {
        await say(input.sessionID, formatInit(await initAt(here, store, cfg, setDefault, ask, input.sessionID)), delivery)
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
