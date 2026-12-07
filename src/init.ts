import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "./config.ts"
import { exists, type Store } from "./state.ts"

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

- \`state/\` — work in flight: briefs, reports, context, task files, routing log
- \`${wikiPath}/\` — long-lived notes (see \`${wikiPath}/index.md\`)
- \`repos/\` — gitignored sub-repo clones and their task worktrees
`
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

  await store.record({ event: "init", created, skipped })
  return { created, skipped, notes }
}

export function formatInit(result: InitResult) {
  return [
    "Chief of staff home initialised.",
    result.created.length ? `Created: ${result.created.join(", ")}` : "Created: (nothing new)",
    result.skipped.length ? `Already present: ${result.skipped.join(", ")}` : undefined,
    ...result.notes,
    "Next: copy state/briefs/_template.md when you write a brief (it needs a Done when: line), fill in area pointer lines (or clone each sub-repo under repos/), set the four tier aliases, and start the chief agent.",
  ].filter(Boolean).join("\n")
}

export function initCommand(store: Store, say: (sessionID: string, text: string) => Promise<void>, cfg?: Pick<Config, "areas" | "areaRoot" | "wikiPath">) {
  const wikiPath = cfg?.wikiPath ?? "wiki"
  return {
    name: "chief-init",
    description:
      `Create the home-repo skeleton: state/ (including state/briefs/_template.md), ${wikiPath}/, repos/ gitignore entries, AGENTS.md pointers`
      + (cfg?.areas !== false ? `, and an ${cfg?.areaRoot ?? "areas"}/ template when no area files exist yet` : "")
      + ". Does not overwrite existing files.",
    execute: async ({ sessionID }: { sessionID: string }) => {
      await say(sessionID, formatInit(await initHome(store, cfg)))
    },
  }
}
