import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { repoRoots, type Config } from "../config/resolve.ts"
import { exists, git, type Store } from "./paths.ts"
import { decisionsOf, type SessionBrief } from "./session-codec.ts"

export type BriefWiki = {
  wikiPath: string
  branch: string
  branchTemplate: string
  repos: string[]
}

export type WikiCarry = {
  files: string[]
  lines: string[]
}

type WikiItem = { key: string; line: string }

const PATH_CLAIM = /(?:^|[\s`(])(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+/
const TERM_LINE = /^(?:[-*+]\s+)?([^:—]+?)\s*(?::|—)\s*(.+?)\s*$/
const TERM_DATE = /^(.*?)(?:\.\s*)?(\d{4}-\d{2}-\d{2})\.?$/

export function briefWikiOf(cfg: Config): BriefWiki {
  return {
    wikiPath: cfg.wikiPath,
    branch: cfg.branch,
    branchTemplate: cfg.branchTemplate,
    repos: repoRoots(cfg),
  }
}

function wikiDir(wikiPath: string, home: string) {
  const rel = (wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  return path.join(home, rel)
}

function aboutCode(text: string) {
  return PATH_CLAIM.test(text)
}

function taskBranch(wiki: BriefWiki, task: string, repo: string) {
  const template = wiki.branchTemplate.trim() || wiki.branch
  const wi = /(?:^|[^0-9])(\d+)$/.exec(task)?.[1] ?? task
  return template.replaceAll("{task}", task).replaceAll("{wi}", wi).replaceAll("{repo}", repo)
}

async function isGit(dir: string) {
  return exists(path.join(dir, ".git"))
}

async function gitClones(home: string, repos: string[]) {
  const found: { name: string; dir: string }[] = []
  if (await isGit(home)) found.push({ name: path.basename(home), dir: home })
  for (const root of repos) {
    const base = path.resolve(home, root)
    const names = await readdir(base).catch(() => [] as string[])
    for (const name of names) {
      const dir = path.join(base, name)
      if (await isGit(dir)) found.push({ name, dir })
    }
  }
  return found
}

async function mergedCommit(clone: string, branch: string, task: string) {
  const tip = await git(clone, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).catch(() => "")
  if (tip) return tip
  const merges = await git(clone, "log", "--all", "--merges", "--format=%H%x1f%s").catch(() => "")
  for (const row of merges.split("\n")) {
    const cut = row.indexOf("\x1f")
    if (cut < 0) continue
    const sha = row.slice(0, cut)
    const subject = row.slice(cut + 1)
    if (!subject.includes(branch) && !subject.includes(task)) continue
    const second = await git(clone, "rev-parse", "--verify", "--quiet", `${sha}^2`).catch(() => "")
    return second || sha
  }
  const grepped = await git(clone, "log", "--all", "-1", "--format=%H", `--grep=${branch}`).catch(() => "")
  return grepped || undefined
}

async function codeCitations(store: Store, wiki: BriefWiki, tasks: string[]) {
  const hits: string[] = []
  for (const clone of await gitClones(store.home, wiki.repos)) {
    for (const task of tasks) {
      const sha = await mergedCommit(clone.dir, taskBranch(wiki, task, clone.name), task)
      if (sha) hits.push(`${clone.name}@${sha}`)
    }
  }
  if (hits.length) return [...new Set(hits)]
  const head = await git(store.home, "rev-parse", "HEAD").catch(() => "")
  return head ? [`${path.basename(store.home)}@${head}`] : []
}

export function termsOf(body: string) {
  const start = /^##\s+Terms\s*$/im.exec(body)
  if (!start || start.index === undefined) return []
  const after = body.slice(start.index + start[0].length)
  const next = /^##\s+/m.exec(after)
  const section = (next ? after.slice(0, next.index) : after).trim()
  const terms: { name: string; definition: string; date?: string }[] = []
  for (const raw of section.split("\n")) {
    const match = TERM_LINE.exec(raw.trim())
    if (!match) continue
    const name = match[1].trim()
    let definition = match[2].trim()
    const dated = TERM_DATE.exec(definition)
    let date: string | undefined
    if (dated) {
      definition = dated[1].replace(/\.+$/, "").trim()
      date = dated[2]
    }
    if (!name || !definition) continue
    terms.push({ name, definition, date })
  }
  return terms
}

function citeBit(citations: string[]) {
  return citations.length ? ` ${citations.join(" ")}` : ""
}

async function appendMissing(file: string, heading: string, items: WikiItem[]) {
  if (!items.length) return [] as string[]
  await mkdir(path.dirname(file), { recursive: true })
  const existing = await readFile(file, "utf8").catch(() => "")
  const missing = items.filter((item) => !existing.includes(item.key))
  if (!missing.length) return []
  const base = existing.trim() ? `${existing.trimEnd()}\n` : `${heading}\n\n`
  const next = `${base}${missing.map((item) => item.line).join("\n")}\n`
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, next)
  await rename(tmp, file)
  return missing.map((item) => item.line)
}

/** Copy settled decisions and ## Terms into the wiki. A second call writes nothing already present. */
export async function carryBriefIntoWiki(store: Store, wiki: BriefWiki, brief: SessionBrief): Promise<WikiCarry> {
  const decisions = decisionsOf(brief.body)
  const terms = termsOf(brief.body)
  if (!decisions.length && !terms.length) return { files: [], lines: [] }

  const tasks = brief.tasks.map((task) => task.id)
  const citations = await codeCitations(store, wiki, tasks)
  const dir = wikiDir(wiki.wikiPath, store.home)
  const files: string[] = []
  const lines: string[] = []

  if (decisions.length) {
    const file = path.join(dir, "decisions.md")
    const items = decisions.map((decision) => {
      const claim = `${decision.question}. ${decision.answer}`
      const cite = aboutCode(claim) ? citeBit(citations) : ""
      const key = `${brief.session} D${decision.n}:`
      return {
        key,
        line: `- ${decision.date} — ${key} ${decision.question}. ${decision.answer}.${cite}`,
      }
    })
    const written = await appendMissing(file, "# Decisions", items)
    if (written.length) {
      files.push(path.relative(store.home, file).split(path.sep).join("/"))
      lines.push(...written)
    }
  }

  if (terms.length) {
    const today = new Date().toISOString().slice(0, 10)
    const file = path.join(dir, "terms.md")
    const items = terms.map((term) => {
      const claim = `${term.name}: ${term.definition}`
      const cite = aboutCode(claim) ? citeBit(citations) : ""
      const key = `${brief.session} ${term.name}:`
      const date = term.date ?? today
      return {
        key,
        line: `- ${date} — ${key} ${term.definition}.${cite}`,
      }
    })
    const written = await appendMissing(file, "# Terms", items)
    if (written.length) {
      files.push(path.relative(store.home, file).split(path.sep).join("/"))
      lines.push(...written)
    }
  }

  return { files, lines }
}
