import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { stateDirOf, type Config } from "../config/resolve.ts"
import { SESSION_BRIEF_TEMPLATE } from "../store/sessions.ts"
import { exists, type Store } from "../store/paths.ts"
import { backupThenWrite, emptyResult, type InitMode, type InitResult } from "./result.ts"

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

export async function writeHomeAgents(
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
export async function ensureLocalAgents(dir: string, home: string | undefined, label: string, result: InitResult, stateDir: string) {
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
