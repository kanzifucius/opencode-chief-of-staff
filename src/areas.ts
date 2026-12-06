import { mkdir, readdir, readFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "./config.ts"
import { exists, git, real, type Store } from "./state.ts"

export type RepoPointer = {
  name: string
  description: string
  // Path relative to the home repo, or absolute. Default: <subRepoRoot>/<name>.
  path: string
  clone?: string
  hint?: string
  area: string
  source: string
}

export type AreaInfo = {
  name: string
  file: string
  title?: string
  repos: RepoPointer[]
}

const SEP = /\s+[—–|-]\s+/
const BULLET = /^\s*[-*]\s+/

// One pointer line: name — what it is — local path — clone URL [— hint]
// Path and clone may be omitted (path defaults to <subRepoRoot>/<name>). A lone URL is treated as the clone.
export function parsePointerLine(line: string, area: string, source: string, cfg: Config): RepoPointer | undefined {
  const trimmed = line.replace(BULLET, "").trim()
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("<!--")) return undefined
  // Skip area-index lines that only point at another file.
  if (/\bareas\/[\w.-]+\.md\b/i.test(trimmed) && !/\bhttps?:\/\//i.test(trimmed) && !/\.git\b/i.test(trimmed))
    return undefined
  const parts = trimmed.split(SEP).map((p) => p.trim()).filter(Boolean)
  if (parts.length < 2) return undefined
  const name = parts[0].replace(/^`+|`+$/g, "").replace(/^\*\*?|\*\*?$/g, "")
  if (!/^[\w][\w.-]*$/.test(name)) return undefined
  let description = parts[1] ?? ""
  let local = ""
  let clone: string | undefined
  let hint: string | undefined
  const rest = parts.slice(2)
  for (const part of rest) {
    if (/^(https?:\/\/|git@|ssh:\/\/|file:\/\/|\.\/|\.\.\/)/i.test(part) || part.endsWith(".git")) {
      if (!clone) clone = part
      else if (!hint) hint = part
      continue
    }
    if (!local && (part.includes("/") || part.startsWith(cfg.subRepoRoot))) {
      local = part
      continue
    }
    if (!hint) hint = part
    else description = `${description} — ${part}`
  }
  if (!local) local = path.posix.join(cfg.subRepoRoot.replace(/\\/g, "/"), name)
  return { name, description, path: local, clone, hint, area, source }
}

function parsePointers(text: string, area: string, source: string, cfg: Config) {
  const repos: RepoPointer[] = []
  for (const line of text.split(/\r?\n/)) {
    const pointer = parsePointerLine(line, area, source, cfg)
    if (pointer) repos.push(pointer)
  }
  return repos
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

async function readText(file: string) {
  return readFile(file, "utf8").catch(() => undefined)
}

function absolutePath(home: string, rel: string) {
  return path.isAbsolute(rel) ? rel : path.resolve(home, rel)
}

// Loads every area file and any flat pointer file (AGENTS.md / repos.md).
export async function loadAreas(cfg: Config, home: string): Promise<{ areas: AreaInfo[]; flat: RepoPointer[]; all: RepoPointer[] }> {
  const areas: AreaInfo[] = []
  const flat: RepoPointer[] = []
  const byName = new Map<string, RepoPointer>()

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
    const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim()
    const repos = parsePointers(text, link.name, link.file, cfg)
    areas.push({ name: link.name, file: link.file, title, repos })
    for (const repo of repos) if (!byName.has(repo.name)) byName.set(repo.name, repo)
  }

  // Flat form: pointer lines in AGENTS.md or repos.md (small setups).
  for (const file of ["AGENTS.md", "repos.md"]) {
    const abs = path.join(home, file)
    const text = await readText(abs)
    if (!text) continue
    const repos = parsePointers(text, "flat", file, cfg)
    for (const repo of repos) {
      flat.push(repo)
      if (!byName.has(repo.name)) byName.set(repo.name, repo)
    }
  }

  return { areas, flat, all: [...byName.values()] }
}

export async function findPointer(cfg: Config, home: string, name: string) {
  const { all } = await loadAreas(cfg, home)
  return all.find((r) => r.name === name || path.basename(r.path) === name)
}

export async function areaForRepo(cfg: Config, home: string, repoName: string) {
  const { areas, flat } = await loadAreas(cfg, home)
  for (const area of areas) {
    if (area.repos.some((r) => r.name === repoName || path.basename(r.path) === repoName)) return area
  }
  if (flat.some((r) => r.name === repoName || path.basename(r.path) === repoName))
    return { name: "flat", file: flat.find((r) => r.name === repoName || path.basename(r.path) === repoName)!.source, repos: flat }
  return undefined
}

export function formatAreasList(areas: AreaInfo[], flat: RepoPointer[]) {
  const lines: string[] = []
  if (areas.length) {
    lines.push("Areas:")
    for (const area of areas)
      lines.push(`- ${area.name}\t${area.file}\t${area.repos.length} repo(s)${area.title ? `\t${area.title}` : ""}`)
  }
  if (flat.length) lines.push(`Flat pointers: ${flat.length} in ${[...new Set(flat.map((r) => r.source))].join(", ")}`)
  if (!areas.length && !flat.length) return "No areas or repo pointers found. Add areas/<name>.md (and list them in AGENTS.md), or put pointer lines in AGENTS.md / repos.md."
  return lines.join("\n")
}

export function formatAreaRepos(area: AreaInfo | { name: string; file: string; repos: RepoPointer[] }) {
  if (!area.repos.length) return `${area.name}: no repo pointers in ${area.file}.`
  return [
    `${area.name} (${area.file}):`,
    ...area.repos.map((r) => `- ${r.name}\t${r.description}\t${r.path}\t${r.clone ?? "(no clone URL)"}${r.hint ? `\t${r.hint}` : ""}`),
  ].join("\n")
}

export function formatPointer(pointer: RepoPointer) {
  return [
    `name: ${pointer.name}`,
    `area: ${pointer.area}`,
    `description: ${pointer.description}`,
    `path: ${pointer.path}`,
    `clone: ${pointer.clone ?? "(none)"}`,
    pointer.hint ? `hint: ${pointer.hint}` : undefined,
    `source: ${pointer.source}`,
  ].filter(Boolean).join("\n")
}

export function indexTool(cfg: Config, store: Store) {
  return {
    name: "repo_index",
    description:
      "Progressive disclosure over the home repo's area files and repo pointers. With no arguments, lists areas. With `area`, lists that area's repos. With `repo`, resolves one repo by name (path, clone URL, hint). Does not clone.",
    input: {
      type: "object",
      properties: {
        area: { type: "string", description: "Area name, for example billing. Lists its repos." },
        repo: { type: "string", description: "Repo name. Resolves one pointer." },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { area?: string; repo?: string }
      const loaded = await loadAreas(cfg, store.home)
      if (input.repo) {
        const pointer = loaded.all.find((r) => r.name === input.repo || path.basename(r.path) === input.repo)
        if (!pointer) throw new Error(`No pointer for "${input.repo}". List areas with repo_index, or add a line in areas/<name>.md / repos.md.`)
        await store.record({ event: "repo_index", repo: pointer.name, area: pointer.area })
        return { content: formatPointer(pointer) }
      }
      if (input.area) {
        const area = loaded.areas.find((a) => a.name === input.area)
          ?? (input.area === "flat" ? { name: "flat", file: "AGENTS.md / repos.md", repos: loaded.flat } : undefined)
        if (!area) throw new Error(`No area "${input.area}". Known: ${loaded.areas.map((a) => a.name).join(", ") || "(none)"}.`)
        await store.record({ event: "repo_index", area: area.name })
        return { content: formatAreaRepos(area) }
      }
      await store.record({ event: "repo_index", list: true })
      return { content: formatAreasList(loaded.areas, loaded.flat) }
    },
  }
}

// Clones a missing sub-repo from its recorded pointer only. Never takes an arbitrary URL from the caller.
export async function ensureClone(cfg: Config, store: Store, repoName: string) {
  const root = await real(path.resolve(store.home, cfg.subRepoRoot))
  const pointer = await findPointer(cfg, store.home, repoName)
  const target = pointer
    ? await real(path.isAbsolute(pointer.path) ? pointer.path : path.resolve(store.home, pointer.path))
    : path.join(root, repoName)

  if (await exists(path.join(target, ".git")) || await exists(target)) {
    return { path: target, cloned: false as const, pointer }
  }

  if (!cfg.cloneMissing) {
    throw new Error(`No sub-repo at ${target}. Clone it under ${root} first${pointer?.clone ? ` (pointer clone: ${pointer.clone})` : ""}.`)
  }
  if (!pointer?.clone) {
    throw new Error(
      `No sub-repo at ${target}, and no clone URL in an area pointer for "${repoName}". Add a pointer line with a clone URL in areas/<name>.md (or AGENTS.md / repos.md), then call task_worktree again.`,
    )
  }
  // Only clone URLs that came from a recorded pointer file — never from the tool caller.
  await mkdir(path.dirname(target), { recursive: true })
  await git(path.dirname(target), "clone", pointer.clone, path.basename(target))
  await store.record({ event: "clone", repo: pointer.name, path: target, url: pointer.clone, area: pointer.area, source: pointer.source })
  return { path: target, cloned: true as const, pointer }
}
