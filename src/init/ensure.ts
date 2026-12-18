import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { applyEdits, modify, parse } from "jsonc-parser"
import { AGENT_IDS, packagedAgentText } from "../agents/prompts.ts"
import { stateDirOf, worktreesFolder, type Config } from "../config/resolve.ts"
import { covers, exists, type Store } from "../store/paths.ts"
import { SESSION_DOC_TEMPLATE } from "../store/sessions.ts"
import { renderTemplate } from "../templates.ts"
import { loadAreas, type AreaInfo } from "../tools/areas.ts"
import { pointerSummary } from "../tools/clone.ts"
import { ensureSkills } from "./skills.ts"

export type InitAction = "created" | "updated" | "unchanged"
export type InitStep = { file: string; action: InitAction }
export type InitResult = { steps: InitStep[]; notes: string[]; stateDir: string }
export type InitOptions = Pick<Config, "areaRoot" | "wikiPath" | "stateDir" | "prCreator"> & Partial<Pick<Config, "worktreeRoot">>

export const AREAS_BEGIN = "<!-- chief:areas:begin -->"
export const AREAS_END = "<!-- chief:areas:end -->"

const CONFIG_FILES = [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"]
const defaultConfig = (ignore?: string) => `{
  "$schema": "https://opencode.ai/config.json",
  "default_agent": "chief"${ignore ? `,\n  "watcher": {\n    "ignore": [${JSON.stringify(ignore)}]\n  }` : ""}
}
`

// The worktrees folder as a posix path under the home repo, or undefined when it sits outside it.
function worktreesInHome(base: string, folder: string) {
  const abs = path.resolve(base, folder)
  if (abs === base || !covers(base, abs)) return undefined
  return path.relative(base, abs).split(path.sep).join("/")
}

// Adds `ignore` to watcher.ignore in place. Comments, formatting and existing entries are kept.
function withWatcherIgnore(text: string, ignore: string): { text: string; changed: boolean; unusable: boolean } {
  const root = parse(text, [], { allowTrailingComma: true })
  if (!root || typeof root !== "object" || Array.isArray(root)) return { text, changed: false, unusable: true }
  const watcher = (root as Record<string, unknown>).watcher
  if (watcher !== undefined && (!watcher || typeof watcher !== "object" || Array.isArray(watcher)))
    return { text, changed: false, unusable: true }
  const current = (watcher as Record<string, unknown> | undefined)?.ignore
  if (current !== undefined && !Array.isArray(current)) return { text, changed: false, unusable: true }
  if (current?.includes(ignore)) return { text, changed: false, unusable: false }
  const formattingOptions = { insertSpaces: true, tabSize: 2 }
  const edits = Array.isArray(current)
    ? modify(text, ["watcher", "ignore", -1], ignore, { formattingOptions, isArrayInsertion: true })
    : modify(text, watcher === undefined ? ["watcher"] : ["watcher", "ignore"], watcher === undefined ? { ignore: [ignore] } : [ignore], { formattingOptions })
  return { text: applyEdits(text, edits), changed: true, unusable: false }
}

function withTrailingNewline(text: string) {
  return text.endsWith("\n") ? text : `${text}\n`
}

// Adds "default_agent": "chief" when the key is absent. An existing value is left as it is.
function withDefaultAgent(text: string): { text: string; changed: boolean; unusable: boolean } {
  if (/"default_agent"\s*:/.test(text)) return { text, changed: false, unusable: false }
  const brace = text.indexOf("{")
  if (brace < 0) return { text, changed: false, unusable: true }
  return { text: `${text.slice(0, brace + 1)}\n  "default_agent": "chief",${text.slice(brace + 1)}`, changed: true, unusable: false }
}

export function mergeChiefSection(text: string, pointers: string): { text: string; changed: boolean; added: string[] } {
  const bullets = pointers.split(/\r?\n/).filter((line) => line.startsWith("- "))
  if (!text.includes("## Chief of staff")) {
    return { text: `${withTrailingNewline(text)}\n${pointers}\n`, changed: true, added: bullets }
  }
  const missing = bullets.filter((line) => !text.includes(line))
  if (!missing.length) return { text, changed: false, added: [] }
  const match = /(## Chief of staff[^\n]*\n)([\s\S]*?)(?=\n## |\n#[^#]|$)/.exec(text)
  if (!match || match.index === undefined) {
    return { text: `${withTrailingNewline(text)}\n${missing.join("\n")}\n`, changed: true, added: missing }
  }
  const body = (match[2] ?? "").replace(/\s*$/, "")
  const inserted = `${body}${body.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`
  const after = text.slice(match.index + match[0].length)
  return { text: `${text.slice(0, match.index)}${match[1] ?? ""}${inserted}${after}`, changed: true, added: missing }
}

async function ensureDir(base: string, rel: string, steps: InitStep[]) {
  const dir = path.join(base, rel)
  if (await exists(dir)) return steps.push({ file: `${rel}/`, action: "unchanged" })
  await mkdir(dir, { recursive: true })
  steps.push({ file: `${rel}/`, action: "created" })
}

// Writes the file when it is missing. With replace, it is rewritten whenever the content differs.
async function ensureFile(base: string, rel: string, content: string, steps: InitStep[], replace = false) {
  const file = path.join(base, rel)
  const text = withTrailingNewline(content)
  const current = await readFile(file, "utf8").catch(() => undefined)
  if (current === undefined) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text)
    return steps.push({ file: rel, action: "created" })
  }
  if (replace && current !== text) {
    await writeFile(file, text)
    return steps.push({ file: rel, action: "updated" })
  }
  steps.push({ file: rel, action: "unchanged" })
}

async function ensureGitignore(base: string, stateDir: string, worktrees: string | undefined, steps: InitStep[]) {
  const file = path.join(base, ".gitignore")
  const current = await readFile(file, "utf8").catch(() => undefined)
  const wanted = [...(worktrees ? [`${worktrees}/`] : []), ".opencode/node_modules/", `${stateDir.replace(/\/$/, "")}/`]
  const lines = (current ?? "").split(/\r?\n/)
  const missing = wanted.filter((line) => !lines.includes(line))
  if (current === undefined) {
    await writeFile(file, `${wanted.join("\n")}\n`)
    return steps.push({ file: ".gitignore", action: "created" })
  }
  if (!missing.length) return steps.push({ file: ".gitignore", action: "unchanged" })
  await appendFile(file, `${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`)
  steps.push({ file: ".gitignore", action: "updated" })
}

async function ensureAgentsMd(base: string, pointers: string, steps: InitStep[]) {
  const file = path.join(base, "AGENTS.md")
  const current = await readFile(file, "utf8").catch(() => undefined)
  if (current === undefined) {
    await writeFile(file, `# Home repo\n\n${pointers}\n`)
    return steps.push({ file: "AGENTS.md", action: "created" })
  }
  const merged = mergeChiefSection(current, pointers)
  if (!merged.changed) return steps.push({ file: "AGENTS.md", action: "unchanged" })
  await writeFile(file, withTrailingNewline(merged.text))
  steps.push({ file: "AGENTS.md", action: "updated" })
}

export function areasBlock(areas: AreaInfo[]) {
  const lines = areas.map((area) => {
    const what = area.summary ?? area.title
    const keywords = area.keywords?.length ? `Keywords: ${area.keywords.join(", ")}. ` : ""
    const names = area.repos.map((repo) => repo.name).join(", ")
    return `- ${area.name} — ${what ? `${what} ` : ""}${keywords}Repos: ${names || "none"}. — see \`${area.file}\``
  })
  const deployed = areas.flatMap((area) => area.repos.filter((repo) => repo.deployedBy).map((repo) => `- ${repo.name} (${area.name}) — ${repo.deployedBy}`))
  const block = deployed.length ? ["", "Deployed by:", ...deployed] : []
  return [AREAS_BEGIN, ...(lines.length ? lines : ["- (no area files yet)"]), ...block, AREAS_END].join("\n")
}

// Rewrites the generated list between the area markers. A hand-written ## Areas section without markers is left alone.
export function mergeAreasBlock(text: string, block: string, section: string): { text: string; changed: boolean; handWritten: boolean } {
  const begin = text.indexOf(AREAS_BEGIN)
  const end = text.indexOf(AREAS_END)
  if (begin >= 0 && end > begin) {
    const next = `${text.slice(0, begin)}${block}${text.slice(end + AREAS_END.length)}`
    return { text: next, changed: next !== text, handWritten: false }
  }
  if (/^## Areas\s*$/m.test(text)) return { text, changed: false, handWritten: true }
  return { text: `${withTrailingNewline(text)}\n${section}\n\n${block}\n`, changed: true, handWritten: false }
}

async function ensureAreasBlock(base: string, cfg: Config, steps: InitStep[], notes: string[]) {
  const file = path.join(base, "AGENTS.md")
  const current = await readFile(file, "utf8").catch(() => "")
  const { areas } = await loadAreas(cfg, base)
  const merged = mergeAreasBlock(current, areasBlock(areas), renderTemplate("init/areas-pointers.md", { areaRoot: cfg.areaRoot }))
  if (merged.handWritten) {
    notes.push(`AGENTS.md has a hand-written ## Areas section, so it was left as it is. Put ${AREAS_BEGIN} and ${AREAS_END} inside it to let /chief-init keep the list current.`)
    return
  }
  if (!merged.changed) return
  await writeFile(file, withTrailingNewline(merged.text))
  const step = steps.find((item) => item.file === "AGENTS.md")
  if (step && step.action === "unchanged") step.action = "updated"
}

// Sets default_agent and, when the worktrees folder is inside the home repo, adds it to watcher.ignore.
async function ensureConfig(base: string, ignore: string | undefined, steps: InitStep[], notes: string[]) {
  let chosen = "opencode.jsonc"
  let present = false
  for (const rel of CONFIG_FILES) {
    if (await exists(path.join(base, rel))) {
      chosen = rel
      present = true
      break
    }
  }
  const file = path.join(base, chosen)
  const text = present ? await readFile(file, "utf8") : ""
  if (!text.trim()) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, defaultConfig(ignore))
    return steps.push({ file: chosen, action: present ? "updated" : "created" })
  }
  const agent = withDefaultAgent(text)
  if (agent.unusable) {
    notes.push(`Could not set default_agent in ${chosen}: it is not a JSON object, so it was left unchanged.`)
    return steps.push({ file: chosen, action: "unchanged" })
  }
  let next = agent.text
  let changed = agent.changed
  if (ignore) {
    const watcher = withWatcherIgnore(next, ignore)
    if (watcher.unusable) notes.push(`Could not add "${ignore}" to watcher.ignore in ${chosen}: watcher or watcher.ignore has an unexpected shape, so it was left as it is.`)
    else {
      next = watcher.text
      changed = changed || watcher.changed
    }
  }
  if (!changed) return steps.push({ file: chosen, action: "unchanged" })
  await writeFile(file, withTrailingNewline(next))
  steps.push({ file: chosen, action: "updated" })
}

// Brings the repo up to date. Every step reads what is there and writes only what differs.
export async function ensureHome(here: string, store: Store | undefined, cfg?: InitOptions): Promise<InitResult> {
  const steps: InitStep[] = []
  const notes: string[] = []
  const stateDir = store?.stateDir || stateDirOf(cfg ?? {})
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const areaRoot = cfg?.areaRoot ?? "areas"
  const base = store?.home ?? here
  const worktreeRoot = worktreesFolder({ worktreeRoot: cfg?.worktreeRoot ?? "worktrees" })
  const inHome = worktreesInHome(base, worktreeRoot)

  if (store) {
    for (const dir of [stateDir, `${stateDir}/sessions`, `${stateDir}/archive`, ...(inHome ? [inHome] : []), wikiPath])
      await ensureDir(base, dir, steps)
    await ensureFile(base, `${stateDir}/sessions/_template.md`, SESSION_DOC_TEMPLATE, steps, true)
    await ensureFile(base, `${wikiPath}/index.md`, renderTemplate("init/wiki-index.md"), steps)
  } else notes.push("No home repo was found, so only this directory was set up.")

  const pointers = renderTemplate("init/agents-layout.md", { stateDir, wikiPath, worktreeRoot })
  {
    const names = await readdir(path.join(base, areaRoot)).catch(() => [] as string[])
    const found = names.some((name) => name.endsWith(".md") && !name.startsWith("_"))
    if (!found) await ensureFile(base, `${areaRoot}/billing.md`, renderTemplate("init/area.md"), steps)
  }
  await ensureGitignore(base, stateDir, inHome, steps)
  await ensureAgentsMd(base, pointers, steps)
  {
    const areaCfg = { ...cfg, areaRoot } as Config
    await ensureAreasBlock(base, areaCfg, steps, notes)
    const summary = await pointerSummary(areaCfg, base)
    if (summary.pointers) {
      const missing = summary.missing
        ? `${summary.missing} not cloned yet. Run \`/chief clone\` (or \`/chief clone <area>\`) to clone them.`
        : "all on disk."
      notes.push(`Area pointers: ${summary.pointers} repo${summary.pointers === 1 ? "" : "s"} in ${summary.areas} area${summary.areas === 1 ? "" : "s"}, ${missing}`)
    }
    const bare = summary.loaded.areas.filter((area) => !area.summary && area.repos.length).map((area) => area.name)
    if (bare.length) notes.push(`No summary yet for area${bare.length === 1 ? "" : "s"} ${bare.join(", ")}. Add \`summary:\` to the front matter (one line on what the area covers) so the chief can pick an area from AGENTS.md.`)
    if (summary.placeholders) notes.push(`${summary.placeholders} pointer${summary.placeholders === 1 ? " still uses" : "s still use"} the example clone URL. Replace it with the real repo.`)
  }
  if (!inHome)
    notes.push(`The worktrees folder ${worktreeRoot} is outside the home repo, so it was not added to watcher.ignore or .gitignore, and not created. Ignore it in your editor and file watcher yourself if needed.`)
  await ensureConfig(base, inHome ? `${inHome}/**` : undefined, steps, notes)
  for (const id of AGENT_IDS) {
    if (id === "pr-creator" && !cfg?.prCreator) continue
    await ensureFile(base, `.opencode/agents/${id}.md`, packagedAgentText(id), steps, true)
  }
  await ensureSkills(base, steps, notes)
  return { steps, notes, stateDir }
}

export function formatInit(result: InitResult) {
  const of = (action: InitAction) => result.steps.filter((step) => step.action === action).map((step) => step.file)
  const created = of("created")
  const updated = of("updated")
  const unchanged = of("unchanged")
  const fresh = result.steps.some((step) => step.file === `${result.stateDir}/` && step.action === "created")
  return [
    fresh ? "Chief of staff initialised." : created.length || updated.length ? "Chief of staff updated." : "Chief of staff is up to date. Nothing changed.",
    created.length ? `Created: ${created.join(", ")}` : undefined,
    updated.length ? `Updated: ${updated.join(", ")}` : undefined,
    unchanged.length ? `Unchanged: ${unchanged.join(", ")}` : undefined,
    ...result.notes,
    `Next: call session_start (pattern in ${result.stateDir}/sessions/_template.md), then task_open. Fill in each area file's repos: front matter. Start the chief session on a strong tier model.`,
  ].filter(Boolean).join("\n")
}
