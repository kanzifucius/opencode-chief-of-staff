import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "./config.ts"
import { exists, fromHome, type Store } from "./state.ts"

const WIKI_INDEX = `# Wiki

Long-lived knowledge for this home repo. One page per thing. Date each claim and cite \`repo@commit\`. Supersede rather than overwrite.

## Index

- (add pages here)
`

const BRIEF_TEMPLATE = `# <id> <title>

Goal: the outcome and why it matters, in a paragraph.
Pointers: files to read. Paths, not pasted content.
Scope: what may change, and what must not.

Done when: the commands that must pass (for example \`npm test\`)

The line above has to start with "Done when:". An [impl] or [review] delegation is refused without it.
`

function agentsPointers(wikiPath: string) {
  return `## Chief of staff layout

- The default agent is \`chief\` (chief of staff). It coordinates; it does not implement.
- \`state/\` — work in flight: briefs, reports, context, task files, routing log
- \`${wikiPath}/\` — long-lived notes (see \`${wikiPath}/index.md\`)
- \`repos/\` — gitignored sub-repo clones and their task worktrees
`
}

// Written into the repo where /chief-init actually runs, when that is not the home repo.
function localAgents(home: string | undefined) {
  const where = home
    ? ` The agency home is \`${home}\`. Briefs, reports and the routing log are in that repo under \`state/\`.`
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

// Sets "default_agent" to chief without dropping comments or other keys. A file that is not an object is left alone.
function withDefaultAgent(text: string): { text: string; changed: boolean; unusable: boolean } {
  const current = text.match(/"default_agent"\s*:\s*"((?:\\.|[^"\\])*)"/)
  if (current) {
    if (current[1] === "chief") return { text, changed: false, unusable: false }
    return { text: text.replace(current[0], `"default_agent": "chief"`), changed: true, unusable: false }
  }
  const brace = text.indexOf("{")
  if (brace < 0) return { text, changed: false, unusable: true }
  return { text: `${text.slice(0, brace + 1)}\n  "default_agent": "chief",${text.slice(brace + 1)}`, changed: true, unusable: false }
}

const AREAS_POINTERS = `## Areas

List areas here; each area file holds repo pointers (progressive disclosure). For a small setup, put pointer lines directly in this file or in \`repos.md\` instead.

- billing — see \`areas/billing.md\`
`

const AREA_TEMPLATE = `# Billing

Repos in this area. One pointer line per repo: name — what it is — local path — clone URL — optional hint.

- payments-api — Billing and invoices — repos/payments-api — https://github.com/example/payments-api.git — read its AGENTS.md first
`

const GITIGNORE_LINES = ["repos/", ".opencode/node_modules/"]

export type InitResult = { created: string[]; skipped: string[]; notes: string[] }

// Creates the home-repo skeleton the pattern expects. Never overwrites a file that already has content.
// Skips the sample area file when area files already exist, and uses wikiPath instead of always creating wiki/.
export async function initHome(store: Store, cfg?: Pick<Config, "areas" | "areaRoot" | "wikiPath">): Promise<InitResult> {
  const created: string[] = []
  const skipped: string[] = []
  const notes: string[] = []
  const home = store.home
  const withAreas = cfg?.areas !== false
  const areaRoot = cfg?.areaRoot ?? "areas"
  const wikiPath = (cfg?.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"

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

  for (const dir of ["state", "state/briefs", "state/reports", "state/context", "state/tasks", "state/size", "state/complexity", "state/worktrees", "repos"])
    await ensureDir(dir)

  await ensureFile("state/briefs/_template.md", BRIEF_TEMPLATE)
  await ensureFile("state/routing.jsonl", "")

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
  const missing = GITIGNORE_LINES.filter((line) => !ignore.split(/\r?\n/).includes(line))
  if (missing.length) {
    await appendFile(ignorePath, `${ignore && !ignore.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`)
    created.push(`.gitignore (+ ${missing.join(", ")})`)
  } else if (await exists(ignorePath)) skipped.push(".gitignore")
  else {
    await writeFile(ignorePath, missing.join("\n") + "\n")
    created.push(".gitignore")
  }

  const agents = path.join(home, "AGENTS.md")
  const pointers = agentsPointers(wikiPath)
  if (!(await exists(agents))) {
    await writeFile(agents, `# Home repo\n\n${pointers}\n${withAreas && !areasExist ? AREAS_POINTERS.replace(/areas\//g, `${areaRoot}/`) + "\n" : ""}`)
    created.push("AGENTS.md")
  } else {
    const text = await readFile(agents, "utf8")
    let changed = false
    if (!text.includes("state/") || (!text.includes(`${wikiPath}/`) && !text.includes("wiki/"))) {
      await appendFile(agents, `\n${pointers}\n`)
      changed = true
      notes.push(`Appended the state/ and ${wikiPath}/ pointers to AGENTS.md.`)
    }
    if (withAreas && !areasExist && !text.includes(`${areaRoot}/`) && !text.includes("## Areas")) {
      await appendFile(agents, `\n${AREAS_POINTERS.replace(/areas\//g, `${areaRoot}/`)}\n`)
      changed = true
      notes.push(`Appended the ${areaRoot}/ pointers to AGENTS.md.`)
    }
    if (changed) created.push("AGENTS.md (pointers appended)")
    else skipped.push("AGENTS.md")
  }

  return { created, skipped, notes }
}

export function formatInit(result: InitResult) {
  return [
    "Chief of staff home initialised.",
    result.created.length ? `Created: ${result.created.join(", ")}` : "Created: (nothing new)",
    result.skipped.length ? `Already present: ${result.skipped.join(", ")}` : undefined,
    ...result.notes,
    "Next: copy state/briefs/_template.md when you write a brief (it needs a Done when: line), fill in area pointer lines (or clone each sub-repo under repos/), and set the four tier aliases. The default agent is chief.",
  ].filter(Boolean).join("\n")
}

// default_agent in the OpenCode config of the directory the command ran in. A .opencode config wins over one at the root.
async function setDefaultAgentFile(dir: string, home: string | undefined, result: InitResult) {
  const label = (rel: string) => (home && home !== dir ? fromHome(home, path.join(dir, rel)) : rel)
  let chosen = "opencode.jsonc"
  let present = false
  for (const rel of CONFIG_FILES) {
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

// AGENTS.md in the directory the command ran in, when that is not the home repo. Never replaces an existing file.
async function ensureLocalAgents(dir: string, home: string | undefined, result: InitResult) {
  const rel = home && home !== dir ? fromHome(home, path.join(dir, "AGENTS.md")) : "AGENTS.md"
  const file = path.join(dir, "AGENTS.md")
  try {
    if (!(await exists(file))) {
      const body = `# Repository\n\n${localAgents(home && home !== dir ? home : undefined)}`
      await writeFile(file, body.endsWith("\n") ? body : `${body}\n`)
      result.created.push(rel)
      return
    }
    const text = await readFile(file, "utf8")
    if (text.includes(CHIEF_SECTION)) {
      result.skipped.push(rel)
      return
    }
    await appendFile(file, `${text.endsWith("\n") ? "" : "\n"}\n${localAgents(home && home !== dir ? home : undefined)}`)
    result.created.push(`${rel} (chief of staff appended)`)
  } catch (error) {
    result.notes.push(`Could not write ${rel}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// Home skeleton when this directory is the agency home, plus AGENTS.md and default_agent wherever the command ran.
export async function initAt(
  here: string,
  store: Store | undefined,
  cfg: Pick<Config, "areas" | "areaRoot" | "wikiPath"> | undefined,
  setDefault: () => Promise<void>,
): Promise<InitResult> {
  const result = store
    ? await initHome(store, cfg)
    : { created: [] as string[], skipped: [] as string[], notes: ["No home repo was found, so only this directory was initialised."] }
  if (!store || store.home !== here) await ensureLocalAgents(here, store?.home, result)
  await setDefaultAgentFile(here, store?.home, result)
  try {
    await setDefault()
    result.notes.push("The running default agent is now chief.")
  } catch (error) {
    result.notes.push(`Could not switch the running default agent to chief (${error instanceof Error ? error.message : String(error)}).`)
  }
  if (store) await store.record({ event: "init", created: result.created, skipped: result.skipped, directory: here })
  return result
}

export function initCommand(
  here: string,
  store: Store | undefined,
  say: (sessionID: string, text: string) => Promise<void>,
  setDefault: () => Promise<void>,
  cfg?: Pick<Config, "areas" | "areaRoot" | "wikiPath">,
) {
  const wikiPath = cfg?.wikiPath ?? "wiki"
  return {
    name: "chief-init",
    description:
      `Create the home-repo skeleton: state/ (including state/briefs/_template.md), ${wikiPath}/, repos/ gitignore entries, AGENTS.md pointers`
      + (cfg?.areas !== false ? `, and an ${cfg?.areaRoot ?? "areas"}/ template when no area files exist yet` : "")
      + ". Sets the default agent to chief, and writes AGENTS.md in the repository where it is run. Does not overwrite existing files.",
    execute: async ({ sessionID }: { sessionID: string }) => {
      await say(sessionID, formatInit(await initAt(here, store, cfg, setDefault)))
    },
  }
}
