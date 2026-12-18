import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { type Config } from "../config/resolve.ts"
import { loadAreas } from "../tools/areas.ts"
import { listTaskHistory } from "./history.ts"
import { exists, git, type Store } from "./paths.ts"
import { type SessionDoc } from "./session-codec.ts"

export type DocWiki = {
  wikiPath: string
  branch: string
  branchTemplate: string
  areaRoot: string
}

export type WikiCarry = {
  files: string[]
  lines: string[]
}

type WikiItem = { key: string; line: string }

const PATH_CLAIM = /(?:^|[\s`(])(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+/
const TERM_LINE = /^(?:[-*+]\s+)?([^:—]+?)\s*(?::|—)\s*(.+?)\s*$/
const TERM_DATE = /^(.*?)(?:\.\s*)?(\d{4}-\d{2}-\d{2})\.?$/

export function docWikiOf(cfg: Config): DocWiki {
  return {
    wikiPath: cfg.wikiPath,
    branch: cfg.branch,
    branchTemplate: cfg.branchTemplate,
    areaRoot: cfg.areaRoot,
  }
}

function wikiDir(wikiPath: string, home: string) {
  const rel = (wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  return path.join(home, rel)
}

function aboutCode(text: string) {
  return PATH_CLAIM.test(text)
}

function taskBranch(wiki: DocWiki, task: string, repo: string) {
  const template = wiki.branchTemplate.trim() || wiki.branch
  const wi = /(?:^|[^0-9])(\d+)$/.exec(task)?.[1] ?? task
  return template.replaceAll("{task}", task).replaceAll("{wi}", wi).replaceAll("{repo}", repo)
}

async function isGit(dir: string) {
  return exists(path.join(dir, ".git"))
}

async function gitClones(home: string, areaRoot: string) {
  const found: { name: string; dir: string }[] = []
  if (await isGit(home)) found.push({ name: path.basename(home), dir: home })
  const areas = await loadAreas({ areaRoot }, home).catch(() => undefined)
  for (const pointer of areas?.all ?? []) {
    const dir = path.isAbsolute(pointer.path) ? pointer.path : path.resolve(home, pointer.path)
    if (await isGit(dir)) found.push({ name: path.basename(dir), dir })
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

async function codeCitations(store: Store, wiki: DocWiki, tasks: string[]) {
  const hits: string[] = []
  for (const clone of await gitClones(store.home, wiki.areaRoot)) {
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

function termItem(session: string, term: { name: string; definition: string; date?: string }, cite = "") {
  const key = `${session} ${term.name}:`
  const date = term.date ?? new Date().toISOString().slice(0, 10)
  return { key, line: `- ${date} — ${key} ${term.definition}.${cite}` }
}

/** Write one term to <wiki>/GLOSSARY.md during the grill. The close-time carry skips a line already there. */
export async function writeGlossaryTerm(store: Store, wiki: DocWiki, session: string, term: { name: string; definition: string }) {
  const file = path.join(wikiDir(wiki.wikiPath, store.home), "GLOSSARY.md")
  const written = await appendMissing(file, "# Glossary", [termItem(session, term)])
  return written.length ? path.relative(store.home, file).split(path.sep).join("/") : undefined
}

function adrSlug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "decision"
}

/** Write a durable decision as <wiki>/adr/NNNN-slug.md during the grill. One file per session decision. */
export async function writeAdr(
  store: Store,
  wiki: DocWiki,
  session: string,
  decision: { n: number; question: string; answer: string; date: string },
) {
  const dir = path.join(wikiDir(wiki.wikiPath, store.home), "adr")
  await mkdir(dir, { recursive: true })
  const names = (await readdir(dir).catch(() => [] as string[])).filter((name) => /^\d{4}-.*\.md$/.test(name)).sort()
  const key = `Session: ${session} D${decision.n}`
  for (const name of names) {
    if ((await readFile(path.join(dir, name), "utf8").catch(() => "")).includes(key)) {
      return path.relative(store.home, path.join(dir, name)).split(path.sep).join("/")
    }
  }
  const next = names.reduce((max, name) => Math.max(max, Number(name.slice(0, 4))), 0) + 1
  const file = path.join(dir, `${String(next).padStart(4, "0")}-${adrSlug(decision.question)}.md`)
  const text = `# ${decision.question}\n\n- Status: accepted\n- Date: ${decision.date}\n- ${key}\n\n${decision.answer}\n`
  await writeFile(file, text)
  return path.relative(store.home, file).split(path.sep).join("/")
}

function closedTaskLine(task: Awaited<ReturnType<typeof listTaskHistory>>[number]) {
  const title = task.title && task.title !== task.task ? `${task.task} ${task.title}` : task.task
  const outcome = task.outcome?.replace(/\s+/g, " ").replace(/\.+$/, "").trim()
  const parts = [
    task.terminal === "completed" ? undefined : task.terminal,
    outcome,
    task.doneWhen ? `Done when: ${task.doneWhen.replace(/\s+/g, " ").trim()}` : undefined,
    task.prUrl ? `PR: ${task.prUrl}` : undefined,
  ].filter(Boolean)
  return parts.length ? `- ${title} — ${parts.join(". ")}` : `- ${title}`
}

/** One block per session in <wiki>/closed-tasks.md, from the history records of its closed tasks. The session marker keeps a second call from repeating it. */
async function carryClosedTasks(store: Store, dir: string, doc: SessionDoc) {
  const closed = (await listTaskHistory(store)).filter((task) => task.sessionKey === doc.session)
    .sort((a, b) => a.closedAt.localeCompare(b.closedAt))
  if (!closed.length) return [] as string[]
  const marker = `<!-- chief:session:${doc.session} -->`
  const file = path.join(dir, "closed-tasks.md")
  const existing = await readFile(file, "utf8").catch(() => "")
  if (existing.includes(marker)) return []
  const date = new Date().toISOString().slice(0, 10)
  const block = [`## ${doc.title} — ${date} ${marker}`, "", ...closed.map(closedTaskLine)].join("\n")
  await mkdir(dir, { recursive: true })
  const base = existing.trim() ? `${existing.trimEnd()}\n\n` : "# Closed tasks\n\n"
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, `${base}${block}\n`)
  await rename(tmp, file)
  return [block]
}

/** Copy settled decisions, ## Terms and closed tasks into the wiki. A second call writes nothing already present. */
export async function carryDocIntoWiki(store: Store, wiki: DocWiki, doc: SessionDoc): Promise<WikiCarry> {
  const decisions = doc.decisions
  const terms = termsOf(doc.body)

  const tasks = doc.tasks.map((task) => task.id)
  const citations = decisions.length || terms.length ? await codeCitations(store, wiki, tasks) : []
  const dir = wikiDir(wiki.wikiPath, store.home)
  const files: string[] = []
  const lines: string[] = []

  if (decisions.length) {
    const file = path.join(dir, "decisions.md")
    const items = decisions.map((decision) => {
      const claim = `${decision.question}. ${decision.answer}`
      const cite = aboutCode(claim) ? citeBit(citations) : ""
      const key = `${doc.session} D${decision.n}:`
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
    const file = path.join(dir, "GLOSSARY.md")
    const items = terms.map((term) => {
      const claim = `${term.name}: ${term.definition}`
      const cite = aboutCode(claim) ? citeBit(citations) : ""
      const key = `${doc.session} ${term.name}:`
      const date = term.date ?? today
      return {
        key,
        line: `- ${date} — ${key} ${term.definition}.${cite}`,
      }
    })
    const written = await appendMissing(file, "# Glossary", items)
    if (written.length) {
      files.push(path.relative(store.home, file).split(path.sep).join("/"))
      lines.push(...written)
    }
  }

  const closed = await carryClosedTasks(store, dir, doc)
  if (closed.length) {
    files.push(path.relative(store.home, path.join(dir, "closed-tasks.md")).split(path.sep).join("/"))
    lines.push(...closed)
  }

  return { files, lines }
}
