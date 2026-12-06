import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { exists, type Store } from "./state.ts"

const WIKI_INDEX = `# Wiki

Long-lived knowledge for this home repo. One page per thing. Date each claim and cite \`repo@commit\`. Supersede rather than overwrite.

## Index

- (add pages here)
`

const AGENTS_POINTERS = `## Chief of staff layout

- \`state/\` — work in flight: briefs, reports, context, task files, routing log
- \`wiki/\` — long-lived notes (see \`wiki/index.md\`)
- \`repos/\` — gitignored sub-repo clones and their task worktrees
`

const GITIGNORE_LINES = ["repos/", ".opencode/node_modules/"]

export type InitResult = { created: string[]; skipped: string[]; notes: string[] }

// Creates the home-repo skeleton the pattern expects. Never overwrites a file that already has content.
export async function initHome(store: Store): Promise<InitResult> {
  const created: string[] = []
  const skipped: string[] = []
  const notes: string[] = []
  const home = store.home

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

  for (const dir of ["state", "state/briefs", "state/reports", "state/context", "state/tasks", "state/size", "state/complexity", "state/worktrees", "wiki", "repos"])
    await ensureDir(dir)

  await ensureFile("wiki/index.md", WIKI_INDEX)
  await ensureFile("state/routing.jsonl", "")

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
  if (!(await exists(agents))) {
    await writeFile(agents, `# Home repo\n\n${AGENTS_POINTERS}\n`)
    created.push("AGENTS.md")
  } else {
    const text = await readFile(agents, "utf8")
    if (!text.includes("wiki/") || !text.includes("state/")) {
      await appendFile(agents, `\n${AGENTS_POINTERS}\n`)
      created.push("AGENTS.md (pointers appended)")
      notes.push("Appended the state/ and wiki/ pointers to AGENTS.md.")
    } else skipped.push("AGENTS.md")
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
    "Next: clone each sub-repo under repos/, set the four tier aliases, and start the chief agent.",
  ].filter(Boolean).join("\n")
}

export function initCommand(store: Store, say: (sessionID: string, text: string) => Promise<void>) {
  return {
    name: "chief-init",
    description: "Create the home-repo skeleton: state/, wiki/, repos/ gitignore entries, and AGENTS.md pointers. Does not overwrite existing files.",
    execute: async ({ sessionID }: { sessionID: string }) => {
      await say(sessionID, formatInit(await initHome(store)))
    },
  }
}
