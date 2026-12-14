import { appendFile, copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { agentFile, agentSpecs } from "./agents.ts"
import { stateDirOf, type Config } from "./config.ts"
import {
  PERMISSION_FORM,
  agentText,
  detectForInit,
  modeKeepsPermissions,
  parseInitRequest,
  permissionChoiceOf,
  permissionDiff,
  permissionsBlock,
  proposalText,
  ruleLines,
  specsFromRoles,
  strictDetection,
  writePermissionsConfig,
  type PermissionChoice,
} from "./init-permissions.ts"
import { rolePermissions } from "./role-permissions.ts"
import { SESSION_BRIEF_TEMPLATE } from "./sessions.ts"
import { exists, type Store } from "./state.ts"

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

/** How a re-run treats files that already exist. Default (when omitted) is skip. */
export type InitMode = "skip" | "merge" | "overwrite"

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

export type InitResult = {
  created: string[]
  skipped: string[]
  updated: string[]
  backedUp: string[]
  notes: string[]
  stateDir?: string
  mode: InitMode
  /** True when the caller omitted a mode and existing files were found (guidance is included). */
  modeGuidance?: boolean
}

function emptyResult(mode: InitMode, stateDir?: string): InitResult {
  return { created: [], skipped: [], updated: [], backedUp: [], notes: [], stateDir, mode }
}

/** Append missing pointer bullets into an existing Chief of staff section without rewriting user lines. */
export function mergeChiefSection(text: string, pointers: string): { text: string; changed: boolean; added: string[] } {
  const bullets = pointers.split(/\r?\n/).filter((line) => line.startsWith("- "))
  if (!text.includes("## Chief of staff")) {
    const next = `${text.endsWith("\n") ? text : `${text}\n`}\n${pointers}\n`
    return { text: next, changed: true, added: bullets }
  }
  const missing = bullets.filter((line) => !text.includes(line))
  if (!missing.length) return { text, changed: false, added: [] }
  const match = /(## Chief of staff[^\n]*\n)([\s\S]*?)(?=\n## |\n#[^#]|$)/.exec(text)
  if (!match || match.index === undefined) {
    const next = `${text.endsWith("\n") ? text : `${text}\n`}\n${missing.join("\n")}\n`
    return { text: next, changed: true, added: missing }
  }
  const start = match.index
  const head = match[1] ?? ""
  const body = match[2] ?? ""
  const before = text.slice(0, start)
  const after = text.slice(start + match[0].length)
  const bodyTrim = body.replace(/\s*$/, "")
  const inserted = `${bodyTrim}${bodyTrim.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`
  return { text: `${before}${head}${inserted}${after}`, changed: true, added: missing }
}

/** Add missing description/mode/permission frontmatter fields; leave the prompt body untouched. */
export function mergeAgentFrontmatter(existing: string, wanted: string): { text: string; changed: boolean; added: string[] } {
  const have = splitFrontmatter(existing)
  const need = splitFrontmatter(wanted)
  if (!have || !need) return { text: existing, changed: false, added: [] }

  const haveFields = parseFrontmatterFields(have.fm)
  const needFields = parseFrontmatterFields(need.fm)
  const added: string[] = []
  let description = haveFields.description
  let mode = haveFields.mode
  if (!description && needFields.description) {
    description = needFields.description
    added.push("description")
  }
  if (!mode && needFields.mode) {
    mode = needFields.mode
    added.push("mode")
  }
  const permissions = [...haveFields.permissions]
  for (const rule of needFields.permissions) {
    if (permissions.includes(rule)) continue
    permissions.push(rule)
    added.push(`permission ${rule}`)
  }
  if (!added.length) return { text: existing, changed: false, added: [] }

  const lines = ["---"]
  if (description) lines.push(`description: ${description}`)
  if (mode) lines.push(`mode: ${mode}`)
  for (const line of haveFields.other) lines.push(line)
  if (permissions.length) {
    lines.push("permissions:")
    for (const rule of permissions) lines.push(rule)
  }
  lines.push("---", have.body.endsWith("\n") ? have.body.replace(/\n$/, "") : have.body, "")
  return { text: lines.join("\n"), changed: true, added }
}

function splitFrontmatter(text: string): { fm: string; body: string } | undefined {
  if (!text.startsWith("---")) return undefined
  const end = text.indexOf("\n---", 3)
  if (end < 0) return undefined
  const fm = text.slice(4, end).replace(/^\r?\n/, "")
  const body = text.slice(end + 4).replace(/^\r?\n/, "")
  return { fm, body }
}

function parseFrontmatterFields(fm: string) {
  const lines = fm.split(/\r?\n/)
  let description: string | undefined
  let mode: string | undefined
  const permissions: string[] = []
  const other: string[] = []
  let inPermissions = false
  for (const line of lines) {
    if (/^permissions:\s*$/.test(line)) {
      inPermissions = true
      continue
    }
    if (inPermissions) {
      if (/^\s+- /.test(line)) {
        permissions.push(line)
        continue
      }
      inPermissions = false
    }
    const desc = /^description:\s*(.*)$/.exec(line)
    if (desc) {
      description = desc[1]
      continue
    }
    const modeMatch = /^mode:\s*(.*)$/.exec(line)
    if (modeMatch) {
      mode = modeMatch[1]
      continue
    }
    if (line.trim()) other.push(line)
  }
  return { description, mode, permissions, other }
}

async function backupThenWrite(file: string, content: string, result: InitResult, label: string) {
  const bak = `${file}.bak`
  if (await exists(file)) {
    await copyFile(file, bak)
    result.backedUp.push(`${label}.bak`)
  }
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content.endsWith("\n") ? content : `${content}\n`)
  result.updated.push(label)
}

export type InitHomeOptions = {
  areas?: boolean
  areaRoot?: string
  wikiPath?: string
  stateDir?: string
  mode?: InitMode
}

// Creates the home-repo skeleton the pattern expects.
// skip: never overwrites. merge: same for wiki/areas/briefs; still creates missing dirs/files.
// overwrite: replaces plugin templates only (with .bak); never touches wiki, areas or briefs content.
export async function initHome(store: Store, cfg?: InitHomeOptions): Promise<InitResult & { sampleArea: boolean }> {
  const mode: InitMode = cfg?.mode ?? "skip"
  const created: string[] = []
  const skipped: string[] = []
  const updated: string[] = []
  const backedUp: string[] = []
  const notes: string[] = []
  const result: InitResult = { created, skipped, updated, backedUp, notes, mode }
  const home = store.home
  const withAreas = cfg?.areas !== false
  const areaRoot = cfg?.areaRoot ?? "areas"
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const stateDir = store.stateDir || stateDirOf(cfg ?? { stateDir: "" })
  result.stateDir = stateDir

  const ensureDir = async (rel: string) => {
    const dir = path.join(home, rel)
    if (await exists(dir)) skipped.push(`${rel}/`)
    else {
      await mkdir(dir, { recursive: true })
      created.push(`${rel}/`)
    }
  }

  const ensureFile = async (rel: string, content: string, opts?: { template?: boolean }) => {
    const file = path.join(home, rel)
    if (await exists(file)) {
      if (opts?.template && mode === "overwrite") {
        await backupThenWrite(file, content, result, rel)
        return content
      }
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

  // Templates are plugin-managed; briefs/<id>.md content is never touched.
  await ensureFile(`${stateDir}/briefs/_template.md`, BRIEF_TEMPLATE, { template: true })
  await ensureFile(`${stateDir}/sessions/_template.md`, SESSION_BRIEF_TEMPLATE, { template: true })

  // Wiki and areas are never overwritten or merged into.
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
  // skip and merge both append missing lines; overwrite does not rewrite .gitignore wholesale.
  if (missing.length) {
    await appendFile(ignorePath, `${ignore && !ignore.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`)
    created.push(`.gitignore (+ ${missing.join(", ")})`)
  } else if (await exists(ignorePath)) skipped.push(".gitignore")
  else {
    await writeFile(ignorePath, `${wanted.join("\n")}\n`)
    created.push(".gitignore")
  }

  return { ...result, sampleArea: withAreas && !areasExist }
}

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

// The home repo's AGENTS.md: layout pointers, and the sample area list only when this init created it.
async function writeHomeAgents(
  home: string,
  cfg: Pick<Config, "areas" | "areaRoot" | "wikiPath" | "stateDir"> | undefined,
  sampleArea: boolean,
  result: InitResult,
) {
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const stateDir = result.stateDir || stateDirOf(cfg ?? { stateDir: "" })
  const areaRoot = cfg?.areaRoot ?? "areas"
  const withAreas = cfg?.areas !== false
  const file = path.join(home, "AGENTS.md")
  const pointers = agentsPointers(wikiPath, stateDir)
  const areas = withAreas && sampleArea ? AREAS_POINTERS.replace(/areas\//g, `${areaRoot}/`) : ""
  const mode = result.mode
  try {
    if (!(await exists(file))) {
      await writeFile(file, `# Home repo\n\n${pointers}\n${areas ? areas + "\n" : ""}`)
      result.created.push("AGENTS.md")
      return
    }
    const text = await readFile(file, "utf8")
    let next = text
    let changed = false
    if (mode === "merge" || !text.includes("## Chief of staff")) {
      if (!text.includes("## Chief of staff")) {
        const merged = mergeChiefSection(next, pointers)
        next = merged.text
        if (merged.changed) {
          changed = true
          result.notes.push(`Appended the ${stateDir}/ and ${wikiPath}/ pointers to AGENTS.md.`)
        }
      } else if (mode === "merge") {
        const merged = mergeChiefSection(next, pointers)
        next = merged.text
        if (merged.changed) {
          changed = true
          result.notes.push(`Merged missing Chief of staff pointer lines into AGENTS.md (${merged.added.length}).`)
        }
      }
    }
    if (areas && !next.includes(`${areaRoot}/`) && !next.includes("## Areas")) {
      next = `${next.endsWith("\n") ? next : `${next}\n`}\n${areas}\n`
      changed = true
      result.notes.push(`Appended the ${areaRoot}/ pointers to AGENTS.md.`)
    }
    if (changed) {
      await writeFile(file, next.endsWith("\n") ? next : `${next}\n`)
      if (mode === "merge" && text.includes("## Chief of staff")) result.updated.push("AGENTS.md (pointers merged)")
      else result.created.push("AGENTS.md (pointers appended)")
    } else result.skipped.push("AGENTS.md")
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
      if (result.mode === "merge") {
        const bullets = section.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("#"))
        const missing = bullets.filter((line) => !text.includes(line))
        if (missing.length) {
          const next = `${text.endsWith("\n") ? text : `${text}\n`}${missing.join("\n")}\n`
          await writeFile(file, next)
          result.updated.push(`${label} (chief lines merged)`)
          result.notes.push(`Merged missing Chief of staff lines into ${label}.`)
          return
        }
      }
      result.skipped.push(label)
      return
    }
    await appendFile(file, `${text.endsWith("\n") ? "" : "\n"}\n${section}`)
    result.created.push(`${label} (chief of staff appended)`)
  } catch (error) {
    result.notes.push(`Could not write ${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// chief.md, scout.md, worker.md and reviewer.md.
// skip: leave existing files. merge: add missing frontmatter fields. overwrite: replace after .bak.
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

function replacePromptKeepingPermissions(existing: string, wanted: string) {
  const kept = permissionsOf(existing)
  if (!kept.length) return wanted
  const lines = wanted.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  let replaced = false
  for (const line of lines) {
    if (/^permissions:\s*$/.test(line)) {
      out.push("permissions:")
      for (const rule of kept) out.push(`  ${rule}`)
      skipping = true
      replaced = true
      continue
    }
    if (skipping) {
      if (/^\s+- /.test(line)) continue
      skipping = false
    }
    out.push(line)
  }
  if (!replaced) return wanted
  return out.join("\n")
}

async function writeAgentDefinitions(
  folder: string,
  cfg: Config,
  result: InitResult,
  specs = agentSpecs(cfg),
  choice: PermissionChoice | undefined = undefined,
) {
  await mkdir(folder, { recursive: true })
  const mode = result.mode
  const keepExisting = modeKeepsPermissions(mode, choice)
  for (const spec of specs) {
    const file = path.join(folder, `${spec.id}.md`)
    const wanted = agentText(spec)
    if (!(await exists(file))) {
      await writeFile(file, wanted)
      result.created.push(file)
      continue
    }
    if (mode === "overwrite") {
      const existing = await readFile(file, "utf8")
      const next = permissionsOf(existing).length ? replacePromptKeepingPermissions(existing, wanted) : wanted
      if (permissionsOf(existing).length && permissionsOf(existing).join("\n") !== permissionsOf(wanted).join("\n"))
        result.notes.push(`Left the permissions block in ${path.basename(file)} unchanged.`)
      await backupThenWrite(file, next, result, file)
      result.notes.push(`Overwrote ${path.basename(file)} (previous copy at ${path.basename(file)}.bak).`)
      continue
    }
    if (mode === "merge") {
      const existing = await readFile(file, "utf8")
      if (permissionsOf(existing).length) {
        result.skipped.push(file)
        result.notes.push(`Left the existing permissions block in ${path.basename(file)}. Merge does not rewrite it.`)
        continue
      }
      const merged = mergeAgentFrontmatter(existing, wanted)
      if (merged.changed) {
        await writeFile(file, merged.text.endsWith("\n") ? merged.text : `${merged.text}\n`)
        result.updated.push(`${file} (+ ${merged.added.join(", ")})`)
        result.notes.push(`Merged agent frontmatter into ${path.basename(file)}: ${merged.added.join(", ")}.`)
      } else result.skipped.push(file)
      continue
    }
    result.skipped.push(file)
  }
}

async function applyPermissions(
  here: string,
  home: string | undefined,
  configDir: string,
  agentsDir: string,
  cfg: Config,
  result: InitResult,
  mode: InitMode,
  sessionID: string,
  opts?: {
    permissions?: PermissionChoice
    askPermissions?: (sessionID: string) => Promise<PermissionChoice | "cancel">
  },
) {
  const detection = await detectForInit(here, home, cfg)
  const proposed = rolePermissions(detection, cfg)
  result.notes.push(proposalText(detection, proposed))
  result.notes.push(`Detection read ${here}.`)
  let choice = opts?.permissions
  if (!choice && opts?.askPermissions) {
    try {
      const answered = await opts.askPermissions(sessionID)
      choice = answered === "cancel" ? "keep" : answered
      if (answered === "cancel") result.notes.push("The permission form was cancelled. Permission rules were left unchanged.")
    } catch (error) {
      choice = "keep"
      result.notes.push(`Could not ask about permissions (${error instanceof Error ? error.message : String(error)}). Permission rules were left unchanged.`)
    }
  }
  if (!choice) {
    choice = "keep"
    result.notes.push("Permissions were not written because this run was non-interactive. Pass --permissions accept, --permissions strict, or --yes.")
  }
  const writeNew = choice === "accept" || choice === "strict"
  const detectionForWrite = choice === "strict" ? strictDetection(detection) : detection
  const roles = rolePermissions(detectionForWrite, cfg)
  const specs = writeNew ? specsFromRoles(agentSpecs(cfg), roles) : agentSpecs(cfg)
  if (writeNew && mode === "skip") {
    result.notes.push("Mode skip prints the proposal and does not change permission rules on files that already exist.")
  }
  for (const spec of specs) {
    const file = path.join(agentsDir, `${spec.id}.md`)
    if (!(await exists(file))) continue
    const existing = permissionsOf(await readFile(file, "utf8"))
    const diff = permissionDiff(existing, ruleLines(spec.permissions))
    if (diff.length) result.notes.push(`Permission diff for ${spec.id}:\n${diff.join("\n")}`)
  }
  const effectiveChoice = writeNew && mode !== "skip" ? choice : writeNew && mode === "skip" ? choice : "keep"
  await writeAgentDefinitions(agentsDir, cfg, result, specs, effectiveChoice)
  if (!writeNew) return
  const configFile = await configPath(configDir)
  if (!configFile) {
    result.notes.push("No OpenCode config file was found, so the permissions block was not written.")
    return
  }
  const written = await writePermissionsConfig(
    configFile,
    permissionsBlock(detectionForWrite, roles, choice === "strict" ? "strict" : "detected"),
    true,
  )
  if (written.kept) result.notes.push(`Left the existing permissions object in ${path.basename(configFile)} unchanged.`)
  else if (written.changed) result.updated.push(`${path.basename(configFile)} (permissions)`)
}

async function configPath(dir: string) {
  for (const rel of [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"]) {
    const file = path.join(dir, rel)
    if (await exists(file)) return file
  }
  return undefined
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
  },
): Promise<InitResult> {
  const stateDir = store?.stateDir || stateDirOf(cfg ?? { stateDir: "" })
  const ready = store
    ? await initHome(store, { ...cfg, mode })
    : { ...emptyResult(mode, stateDir), notes: ["No home repo was found, so only this directory was initialised."], sampleArea: false }
  const result: InitResult = ready
  result.stateDir ??= stateDir
  result.mode = mode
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

export type CommandDelivery = "steer" | "queue"

export function initCommand(
  here: string,
  store: Store | undefined,
  say: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>,
  setDefault: () => Promise<void>,
  ask: (sessionID: string) => Promise<ScopeChoice>,
  cfg?: Config,
  askPermissions?: (sessionID: string) => Promise<PermissionChoice | "cancel">,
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
        const parsed = parseInitRequest(input.prompt?.text)
        if (parsed.error) {
          await say(input.sessionID, parsed.error, delivery)
          return
        }
        if (parsed.dryRun) {
          const detection = await detectForInit(here, store?.home, cfg)
          const body = cfg ? proposalText(detection, rolePermissions(detection, cfg)) : detection.reason
          await say(input.sessionID, `Dry run. Nothing was written.\n${body}`, delivery)
          return
        }
        if (parsed.noAsk && !parsed.permissions) {
          await say(input.sessionID, "chief-init --no-ask needs --permissions accept, strict, or keep. Nothing was written.", delivery)
          return
        }
        const mode = parsed.mode ?? "skip"
        const scopeAsk = parsed.scope
          ? async () => parsed.scope as ScopeChoice
          : ask
        const interactive = Boolean(process.stdin.isTTY) && !parsed.noAsk && !parsed.permissions
        const result = await initAt(here, store, cfg, setDefault, scopeAsk, input.sessionID, mode, {
          modeExplicit: parsed.modeExplicit,
          permissions: parsed.permissions,
          askPermissions: interactive ? askPermissions : undefined,
        })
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
