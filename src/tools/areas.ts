import { mkdir, readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { repoRoots, type Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { exists, git, real, type Store } from "../store/paths.ts"

export type RepoSettings = {
  branchTemplate?: string
  // Shell command run in the worktree when installDeps is on (overrides lockfile detection).
  install?: string
  [key: string]: string | undefined
}

export type RepoPointer = {
  name: string
  // Path relative to the home repo, or absolute. Default: <subRepoRoot>/<name>.
  path: string
  clone?: string
  // Default branch of the remote (informational; clone/fetch still follow origin).
  branch?: string
  // One line on what the repo is for, so the chief can pick the right one. notes says how to work in it.
  purpose?: string
  notes?: string
  settings?: RepoSettings
  area: string
  source: string
}

export type AreaInfo = {
  name: string
  file: string
  title?: string
  // Front matter summary, or the first sentence of the prose when there is none.
  summary?: string
  body: string
  repos: RepoPointer[]
}

export type AreaIssue = {
  file: string
  kind: "missing-front-matter" | "malformed-front-matter" | "missing-fields" | "duplicate-repo"
  detail: string
}

export type LoadedAreas = {
  areas: AreaInfo[]
  all: RepoPointer[]
  issues: AreaIssue[]
}

const NAME = /^[\w][\w.-]*$/
const KNOWN_REPO_KEYS = new Set(["name", "path", "clone", "branch", "purpose", "notes", "settings"])
const SUMMARY_MAX = 200

function primaryRoot(cfg: Config) {
  return (repoRoots(cfg)[0] ?? "repos").replace(/\\/g, "/")
}

function absolutePath(home: string, rel: string) {
  return path.isAbsolute(rel) ? rel : path.resolve(home, rel)
}

async function readText(file: string) {
  return readFile(file, "utf8").catch(() => undefined)
}

// Exact target schema shown wherever an area file needs reformatting.
export const AREA_FRONT_MATTER_SCHEMA = `---
summary: optional one line on what this area covers
repos:
  - name: payments-api
    path: repos/payments-api
    clone: https://github.com/example/payments-api.git
    branch: main
    purpose: optional one line on what the repo is for
    notes: optional notes for agents
    settings:
      branchTemplate: feat/{wi}-{task}
      install: npm ci
---

# Billing

Free prose for people. The YAML above is what the plugin reads; everything below is for humans.
`

export const AREA_FORMAT_BEFORE = `# Billing

Repos in this area. One pointer line per repo: name — what it is — local path — clone URL — optional hint.

- payments-api — Billing and invoices — repos/payments-api — https://github.com/example/payments-api.git — read its AGENTS.md first
`

export const AREA_FORMAT_AFTER = `---
repos:
  - name: payments-api
    path: repos/payments-api
    clone: https://github.com/example/payments-api.git
    branch: main
    notes: read its AGENTS.md first
---

# Billing

Repos in this area. Prose for people belongs here.
`

// Instruction for the chief (and tool/status surfaces) when an area file is not yet valid front matter.
export function areaMigrationInstruction(file: string, detail?: string) {
  const why = detail ? ` ${detail}` : ""
  return [
    `Area file \`${file}\` is not in the structured front-matter format.${why}`,
    "Rewrite that file yourself (you may edit under the area directory). Do not leave loose pointer lines.",
    "Target schema:",
    "",
    AREA_FRONT_MATTER_SCHEMA.trimEnd(),
    "",
    "Before (old loose pointer lines):",
    "",
    AREA_FORMAT_BEFORE.trimEnd(),
    "",
    "After:",
    "",
    AREA_FORMAT_AFTER.trimEnd(),
  ].join("\n")
}

export function formatAreaIssues(issues: AreaIssue[]) {
  if (!issues.length) return ""
  return issues.map((issue) => (issue.kind === "duplicate-repo" ? issue.detail : areaMigrationInstruction(issue.file, issue.detail))).join("\n\n")
}

// Split leading YAML front matter. Cheap: only looks for a --- fence at the start.
export function splitFrontMatter(text: string): { matter: string; body: string } | undefined {
  const normalised = text.replace(/^\uFEFF/, "")
  if (!normalised.startsWith("---\n") && !normalised.startsWith("---\r\n")) return undefined
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalised)
  if (!match) return undefined
  return { matter: match[1], body: normalised.slice(match[0].length) }
}

type YamlValue = string | YamlValue[] | { [key: string]: YamlValue }

// Minimal indentation-based YAML for our area front matter (maps, lists of maps, string values).
function parseSimpleYaml(text: string): { value?: YamlValue; error?: string } {
  const lines = text.split(/\r?\n/)
  type Frame = { indent: number; container: YamlValue; key?: string }
  const root: { [key: string]: YamlValue } = {}
  const stack: Frame[] = [{ indent: -1, container: root }]

  const current = () => stack[stack.length - 1]!

  const asMap = (value: YamlValue): { [key: string]: YamlValue } | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? value : undefined

  const unquote = (raw: string) => {
    const trimmed = raw.trim()
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
      return trimmed.slice(1, -1)
    return trimmed
  }

  const listFor = (frame: Frame, line: number): YamlValue[] | { error: string } => {
    if (Array.isArray(frame.container)) return frame.container
    const map = asMap(frame.container)
    if (!map || frame.key === undefined) return { error: `list item without a key at line ${line}` }
    const existing = map[frame.key]
    if (existing === undefined) {
      const list: YamlValue[] = []
      map[frame.key] = list
      return list
    }
    if (Array.isArray(existing)) return existing
    return { error: `expected a list for "${frame.key}" at line ${line}` }
  }

  const targetMap = (frame: Frame, line: number): { [key: string]: YamlValue } | { error: string } => {
    const map = asMap(frame.container)
    if (!map) return { error: `map entry under a non-map at line ${line}` }
    if (frame.key === undefined) return map
    const nested = map[frame.key]
    if (nested === undefined) {
      const child: { [key: string]: YamlValue } = {}
      map[frame.key] = child
      return child
    }
    const child = asMap(nested)
    if (!child) return { error: `expected a mapping for "${frame.key}" at line ${line}` }
    return child
  }

  const writeMap = (frame: Frame, key: string, value: YamlValue | undefined, indent: number, line: number) => {
    const target = targetMap(frame, line)
    if ("error" in target) return target
    if (value === undefined) {
      // Pending key: the next indented list or map fills it (repos: / settings:).
      stack.push({ indent, container: target, key })
      return undefined
    }
    target[key] = value
    return undefined
  }

  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]!
    if (!raw.trim() || raw.trim().startsWith("#")) continue
    const indent = raw.match(/^[ \t]*/)?.[0].length ?? 0
    const content = raw.slice(indent)
    while (stack.length > 1 && indent <= current().indent) stack.pop()
    const frame = current()
    const line = index + 1

    const listItem = /^-\s*(.*)$/.exec(content)
    if (listItem) {
      const rest = listItem[1]!.trim()
      const list = listFor(frame, line)
      if ("error" in list) return list
      if (!rest) {
        const item: { [key: string]: YamlValue } = {}
        list.push(item)
        stack.push({ indent, container: item })
        continue
      }
      const inline = /^([\w.-]+)\s*:\s*(.*)$/.exec(rest)
      if (inline) {
        const item: { [key: string]: YamlValue } = {}
        const value = inline[2]!.trim()
        if (value) item[inline[1]!] = unquote(value)
        list.push(item)
        stack.push({ indent, container: item })
        continue
      }
      list.push(unquote(rest))
      continue
    }

    const mapEntry = /^([\w.-]+)\s*:\s*(.*)$/.exec(content)
    if (!mapEntry) return { error: `cannot parse line ${line}: ${raw}` }
    const key = mapEntry[1]!
    const valueText = mapEntry[2]!.trim()
    if (valueText === "|" || valueText === ">") return { error: `block scalars are not supported at line ${line}` }
    const error = writeMap(frame, key, valueText ? unquote(valueText) : undefined, indent, line)
    if (error) return error
  }

  return { value: root }
}

function settingsOf(raw: YamlValue | undefined): RepoSettings | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const out: RepoSettings = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.trim()) out[key] = value.trim()
  }
  return Object.keys(out).length ? out : undefined
}

function pointerFromEntry(
  entry: YamlValue,
  area: string,
  source: string,
  cfg: Config,
  index: number,
): { pointer?: RepoPointer; missing?: string[] } {
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    return { missing: [`repos[${index}] must be a mapping`] }
  const missing: string[] = []
  for (const key of Object.keys(entry)) {
    if (!KNOWN_REPO_KEYS.has(key)) missing.push(`repos[${index}] has unknown field "${key}"`)
  }
  const name = typeof entry.name === "string" ? entry.name.trim() : ""
  if (!name || !NAME.test(name)) missing.push(`repos[${index}].name`)
  let local = typeof entry.path === "string" ? entry.path.trim() : ""
  if (!local) {
    if (name && NAME.test(name)) local = path.posix.join(primaryRoot(cfg), name)
    else missing.push(`repos[${index}].path`)
  }
  if (missing.length) return { missing }
  const clone = typeof entry.clone === "string" && entry.clone.trim() ? entry.clone.trim() : undefined
  const branch = typeof entry.branch === "string" && entry.branch.trim() ? entry.branch.trim() : undefined
  const notes = typeof entry.notes === "string" && entry.notes.trim() ? entry.notes.trim() : undefined
  const purpose = typeof entry.purpose === "string" && entry.purpose.trim() ? entry.purpose.trim() : undefined
  return {
    pointer: {
      name,
      path: local,
      clone,
      branch,
      purpose,
      notes,
      settings: settingsOf(entry.settings),
      area,
      source,
    },
  }
}

export type ParsedAreaFile =
  | { ok: true; repos: RepoPointer[]; body: string; title?: string; summary?: string }
  | { ok: false; kind: AreaIssue["kind"]; detail: string }

// Parse one area markdown file. Idempotent: a valid file returns ok with no issue.
export function parseAreaFile(text: string, area: string, source: string, cfg: Config): ParsedAreaFile {
  const split = splitFrontMatter(text)
  if (!split) {
    return {
      ok: false,
      kind: "missing-front-matter",
      detail: "It has no YAML front matter (must start with --- and list repos).",
    }
  }
  const parsed = parseSimpleYaml(split.matter)
  if (parsed.error || parsed.value === undefined || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    return {
      ok: false,
      kind: "malformed-front-matter",
      detail: parsed.error ? `Malformed front matter: ${parsed.error}.` : "Malformed front matter.",
    }
  }
  const reposRaw = parsed.value.repos
  if (reposRaw === undefined) {
    return {
      ok: false,
      kind: "missing-fields",
      detail: 'Front matter must include a "repos" list.',
    }
  }
  if (!Array.isArray(reposRaw)) {
    return {
      ok: false,
      kind: "malformed-front-matter",
      detail: '"repos" must be a YAML list.',
    }
  }
  const repos: RepoPointer[] = []
  const missing: string[] = []
  reposRaw.forEach((entry, index) => {
    const result = pointerFromEntry(entry, area, source, cfg, index)
    if (result.missing?.length) missing.push(...result.missing)
    else if (result.pointer) repos.push(result.pointer)
  })
  if (missing.length) {
    return {
      ok: false,
      kind: "missing-fields",
      detail: `Missing or invalid fields: ${missing.join(", ")}.`,
    }
  }
  const title = /^#\s+(.+)$/m.exec(split.body)?.[1]?.trim()
  const declared = typeof parsed.value.summary === "string" ? parsed.value.summary : ""
  const summary = clip(declared) ?? firstSentence(split.body)
  return { ok: true, repos, body: split.body, title, summary }
}

function clip(text: string) {
  const flat = text.replace(/\s+/g, " ").trim()
  if (!flat) return undefined
  return flat.length > SUMMARY_MAX ? `${flat.slice(0, SUMMARY_MAX - 1).trimEnd()}…` : flat
}

// First sentence of the first prose paragraph. Headings, lists, quotes, tables, code and comments are skipped.
export function firstSentence(body: string) {
  const text = body.replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "")
  for (const paragraph of text.split(/\r?\n\s*\r?\n/)) {
    const trimmed = paragraph.trim()
    if (!trimmed || /^(#|[-*+]\s|\d+\.\s|>|\||<)/.test(trimmed)) continue
    return clip(/^[\s\S]*?[.!?](?=\s|$)/.exec(trimmed)?.[0] ?? trimmed)
  }
  return undefined
}

// Area names listed from AGENTS.md (and similar): "- billing — see areas/billing.md" or "[billing](areas/billing.md)".
export function parseAreaLinks(text: string, areaRoot: string): { name: string; file: string }[] {
  const root = areaRoot.replace(/\\/g, "/").replace(/\/$/, "")
  const found = new Map<string, string>()
  const link = new RegExp(`\\[([^\\]]+)\\]\\((${root}/[^)\\s]+\\.md)\\)`, "gi")
  const bare = new RegExp(`(?:^|\\s)(${root}/[\\w./-]+\\.md)\\b`, "gi")
  const bullet = new RegExp(`^\\s*[-*]\\s+\`?([\\w][\\w.-]*)\`?\\s+[—–|-]\\s+.*?\\b(${root}/[\\w./-]+\\.md)\\b`, "gim")
  for (const match of text.matchAll(link)) found.set(match[1].trim(), match[2].replace(/\\/g, "/"))
  for (const match of text.matchAll(bullet)) found.set(match[1], match[2].replace(/\\/g, "/"))
  for (const match of text.matchAll(bare)) {
    const file = match[1].replace(/\\/g, "/")
    const name = path.basename(file, ".md")
    if (!found.has(name)) found.set(name, file)
  }
  return [...found.entries()].map(([name, file]) => ({ name, file }))
}

// Loads every area file under areaRoot (and any linked from AGENTS.md). Invalid files become issues, not repos.
export async function loadAreas(cfg: Config, home: string): Promise<LoadedAreas> {
  const areas: AreaInfo[] = []
  const issues: AreaIssue[] = []
  const byName = new Map<string, RepoPointer>()
  const listedIn = new Map<string, string[]>()

  const agentsPath = path.join(home, "AGENTS.md")
  const agentsText = await readText(agentsPath)
  const links = agentsText ? parseAreaLinks(agentsText, cfg.areaRoot) : []

  const areaDir = absolutePath(home, cfg.areaRoot)
  if (await exists(areaDir)) {
    const names = await readdir(areaDir).catch(() => [] as string[])
    for (const name of names.filter((n) => n.endsWith(".md") && !n.startsWith("_"))) {
      const file = path.join(cfg.areaRoot, name).replace(/\\/g, "/")
      if (!links.some((l) => l.file === file || path.basename(l.file) === name))
        links.push({ name: path.basename(name, ".md"), file })
    }
  }

  for (const link of links) {
    const abs = absolutePath(home, link.file)
    const text = await readText(abs)
    if (text === undefined) continue
    const parsed = parseAreaFile(text, link.name, link.file, cfg)
    if (!parsed.ok) {
      issues.push({ file: link.file, kind: parsed.kind, detail: parsed.detail })
      areas.push({ name: link.name, file: link.file, body: text, repos: [] })
      continue
    }
    areas.push({
      name: link.name,
      file: link.file,
      title: parsed.title,
      summary: parsed.summary,
      body: parsed.body,
      repos: parsed.repos,
    })
    for (const repo of parsed.repos) {
      if (!byName.has(repo.name)) byName.set(repo.name, repo)
      const files = listedIn.get(repo.name) ?? []
      if (!files.includes(link.file)) files.push(link.file)
      listedIn.set(repo.name, files)
    }
  }
  for (const [name, files] of listedIn) {
    if (files.length < 2) continue
    issues.push({
      file: files[0],
      kind: "duplicate-repo",
      detail: `Repo "${name}" is listed in more than one area file: ${files.join(", ")}. The first one loaded (${files[0]}) wins; remove it from the others.`,
    })
  }

  return { areas, all: [...byName.values()], issues }
}

export async function findPointer(cfg: Config, home: string, name: string) {
  const { all } = await loadAreas(cfg, home)
  return all.find((r) => r.name === name || path.basename(r.path) === name)
}

export async function areaPointerForRepo(cfg: Config, home: string, repoName: string) {
  const { areas } = await loadAreas(cfg, home)
  for (const area of areas) {
    const pointer = area.repos.find((r) => r.name === repoName || path.basename(r.path) === repoName)
    if (pointer) return { area, pointer }
  }
  return undefined
}

export async function areaForRepo(cfg: Config, home: string, repoName: string) {
  return (await areaPointerForRepo(cfg, home, repoName))?.area
}

export function formatAreasList(areas: AreaInfo[], issues: AreaIssue[] = []) {
  const lines: string[] = []
  if (areas.length) {
    lines.push("Areas:")
    for (const area of areas)
      lines.push(
        `- ${area.name}\t${area.file}\t${area.repos.length} repo(s)${area.title ? `\t${area.title}` : ""}${area.summary ? `\t${area.summary}` : ""}`,
      )
  }
  if (!areas.length) lines.push("No areas found. Add areas/<name>.md with YAML front matter (and list them in AGENTS.md).")
  const migration = formatAreaIssues(issues)
  if (migration) lines.push("", migration)
  return lines.join("\n")
}

export function formatAreaRepos(area: AreaInfo) {
  if (!area.repos.length) return `${area.name}: no repos in ${area.file}.`
  return [
    `${area.name} (${area.file}):${area.summary ? ` ${area.summary}` : ""}`,
    ...area.repos.map((r) => {
      const bits = [r.name, r.path, r.clone ?? "(no clone URL)"]
      if (r.branch) bits.push(`branch=${r.branch}`)
      if (r.purpose) bits.push(`purpose: ${r.purpose}`)
      if (r.notes) bits.push(r.notes)
      return `- ${bits.join("\t")}`
    }),
  ].join("\n")
}

export function formatPointer(pointer: RepoPointer) {
  return [
    `name: ${pointer.name}`,
    `area: ${pointer.area}`,
    `path: ${pointer.path}`,
    `clone: ${pointer.clone ?? "(none)"}`,
    pointer.branch ? `branch: ${pointer.branch}` : undefined,
    pointer.purpose ? `purpose: ${pointer.purpose}` : undefined,
    pointer.notes ? `notes: ${pointer.notes}` : undefined,
    pointer.settings?.branchTemplate ? `settings.branchTemplate: ${pointer.settings.branchTemplate}` : undefined,
    pointer.settings?.install ? `settings.install: ${pointer.settings.install}` : undefined,
    `source: ${pointer.source}`,
  ].filter(Boolean).join("\n")
}

function withIssues(content: string, issues: AreaIssue[]) {
  const migration = formatAreaIssues(issues)
  return migration ? `${content}\n\n${migration}` : content
}

export function indexTool(cfg: Config, store: Store) {
  return {
    name: "repo_index",
    description: renderTemplate("tools/index.md"),
    input: {
      type: "object",
      properties: {
        area: { type: "string", description: renderTemplate("tools/index-area.md") },
        repo: { type: "string", description: renderTemplate("tools/index-repo.md") },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { area?: string; repo?: string }
      const loaded = await loadAreas(cfg, store.home)
      if (input.repo) {
        const pointer = loaded.all.find((r) => r.name === input.repo || path.basename(r.path) === input.repo)
        if (!pointer) {
          throw new Error(
            withIssues(
              `No pointer for "${input.repo}". List areas with repo_index, or add it under repos: in areas/<name>.md.`,
              loaded.issues,
            ),
          )
        }
        return { content: withIssues(formatPointer(pointer), loaded.issues) }
      }
      if (input.area) {
        const area = loaded.areas.find((a) => a.name === input.area)
        if (!area) throw new Error(`No area "${input.area}". Known: ${loaded.areas.map((a) => a.name).join(", ") || "(none)"}.`)
        const related = loaded.issues.filter((issue) => issue.file === area.file)
        return { content: withIssues(formatAreaRepos(area), related.length ? related : loaded.issues) }
      }
      return { content: formatAreasList(loaded.areas, loaded.issues) }
    },
  }
}

// Startup / chief-prompt warnings. Cheap: reuses loadAreas; silent once every file is valid.
export async function areaStartupWarnings(cfg: Config, home: string) {
  if (!cfg.areas) return [] as string[]
  const { issues } = await loadAreas(cfg, home)
  return issues.map((issue) => issue.kind === "duplicate-repo" ? `opencode-chief-of-staff: ${issue.detail}` : `opencode-chief-of-staff: ${areaMigrationInstruction(issue.file, issue.detail).split("\n")[0]} Rewrite ${issue.file} to YAML front matter (see repo_index or the chief prompt).`)
}

export function areasPromptSection(issues: AreaIssue[]) {
  if (!issues.length) return ""
  return `## Area file issues

${formatAreaIssues(issues)}`
}

// Clones a missing sub-repo from its recorded pointer only. Never takes an arbitrary URL from the caller.
export async function ensureClone(cfg: Config, store: Store, repoName: string) {
  const roots = await Promise.all(repoRoots(cfg).map((root) => real(path.resolve(store.home, root))))
  const root = roots[0] ?? path.resolve(store.home, "repos")
  const pointer = await findPointer(cfg, store.home, repoName)
  let target = pointer
    ? await real(path.isAbsolute(pointer.path) ? pointer.path : path.resolve(store.home, pointer.path))
    : path.join(root, repoName)
  if (!pointer) {
    for (const candidate of roots) {
      const at = path.join(candidate, repoName)
      if (await exists(at)) {
        target = at
        break
      }
    }
  }

  if (await exists(path.join(target, ".git")) || await exists(target)) {
    return { path: target, cloned: false as const, pointer }
  }

  if (!cfg.areas) {
    throw new Error(`No sub-repo at ${target}. Clone it under ${root} first${pointer?.clone ? ` (pointer clone: ${pointer.clone})` : ""}.`)
  }
  if (!pointer?.clone) {
    throw new Error(
      `No sub-repo at ${target}, and no clone URL in an area file for "${repoName}". Add clone under repos: in areas/<name>.md, then call task_worktree again.`,
    )
  }
  // Only clone URLs that came from a recorded area file — never from the tool caller.
  await mkdir(path.dirname(target), { recursive: true })
  await git(path.dirname(target), "clone", pointer.clone, path.basename(target))
  return { path: target, cloned: true as const, pointer }
}
