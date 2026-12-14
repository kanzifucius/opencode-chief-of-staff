import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { stateDirOf, type Config } from "../config/resolve.ts"
import { SESSION_BRIEF_TEMPLATE } from "../store/sessions.ts"
import { exists, type Store } from "../store/paths.ts"
import { migrateOnInit } from "../store/migrate-layout.ts"
import { renderTemplate } from "../templates.ts"
import { backupThenWrite, emptyResult, type InitMode, type InitResult } from "./result.ts"

const WIKI_INDEX = renderTemplate("init/wiki-index.md")
const BRIEF_TEMPLATE = renderTemplate("init/legacy-brief.md")

function agentsPointers(wikiPath: string, stateDir: string) {
  return renderTemplate("init/agents-layout.md", { stateDir, wikiPath })
}

// Written into the repo where /chief-init actually runs, when that is not the home repo.
function localAgents(home: string | undefined, stateDir: string) {
  const where = home
    ? renderTemplate("init/agents-local-home.md", { home, stateDir })
    : ""
  return renderTemplate("init/agents-local.md", { where })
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

const AREA_TEMPLATE = renderTemplate("init/area.md")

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
  area?: "sample" | "keep" | "name"
  namedArea?: { name: string; repo: string; path: string; clone: string }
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
    `${stateDir}/sessions`,
    `${stateDir}/sessions/_unbound`,
    `${stateDir}/archive`,
    `${stateDir}/index`,
    "repos",
  ])
    await ensureDir(dir)

  // A store still on the flat layout is moved into the new folders, so the plugin can read it.
  const migration = await migrateOnInit(store)
  if (migration.migrated) {
    result.notes.push(`Moved ${migration.moved.length} file(s) in ${stateDir}/ into one folder per session brief.`)
    result.notes.push(...migration.notes)
  }

  // Templates are plugin-managed; brief content is never touched.
  await ensureFile(`${stateDir}/sessions/_legacy-brief.md`, BRIEF_TEMPLATE, { template: true })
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
    else if (cfg?.area === "keep") skipped.push(`${areaRoot}/ (sample area not written)`)
    else if (cfg?.area === "name" && cfg.namedArea?.name) {
      await ensureDir(areaRoot)
      const file = `${cfg.namedArea.name.replace(/[^a-z0-9-]+/gi, "-").replace(/^-|-$/g, "") || "area"}.md`
      const body = [
        "---",
        "repos:",
        `  - name: ${cfg.namedArea.repo || cfg.namedArea.name}`,
        `    path: ${cfg.namedArea.path || `repos/${cfg.namedArea.repo || cfg.namedArea.name}`}`,
        ...(cfg.namedArea.clone ? [`    clone: ${cfg.namedArea.clone}`] : []),
        "    branch: main",
        "---",
        "",
        `# ${cfg.namedArea.name}`,
        "",
      ].join("\n")
      await ensureFile(path.join(areaRoot, file), body)
    } else {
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

  const wroteSample = withAreas && !areasExist && cfg?.area !== "keep" && cfg?.area !== "name"
  return { ...result, sampleArea: wroteSample }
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
  const areas = withAreas && sampleArea ? renderTemplate("init/areas-pointers.md", { areaRoot }) : ""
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
