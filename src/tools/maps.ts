import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { findPointer } from "./areas.ts"
import { repoRoots, type Config } from "../config/resolve.ts"
import { exists, type Store } from "../store/paths.ts"

export const MAP_MAX_LINES = 300
const REPO_NAME = /^[\w][\w.-]*$/

export type MapInput = {
  repo: string
  // Compact markdown: layout and entry points. No code dumps. At most mapMaxLines lines.
  content: string
}

export type MapResult = {
  repo: string
  file: string
  lines: number
  same: boolean
}

function wikiRoot(cfg: Pick<Config, "wikiPath">, home: string) {
  const rel = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  return path.join(home, rel)
}

export function mapMaxLines(cfg: Pick<Config, "mapMaxLines">) {
  const n = cfg.mapMaxLines
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : MAP_MAX_LINES
}

export function mapFile(cfg: Pick<Config, "wikiPath">, home: string, repo: string) {
  return path.join(wikiRoot(cfg, home), "maps", `${repo}.md`)
}

export function lineCount(text: string) {
  if (!text.length) return 0
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n").length
}

function checkedRepo(repo: string) {
  const name = repo.trim()
  if (!name || !REPO_NAME.test(name))
    throw new Error(`"${repo}" is not a repo name. Use the clone folder name, for example app or payments-api.`)
  return name
}

// Absolute path of the sub-repo to survey. Prefers an area pointer when areas are on.
export async function resolveMapRepo(cfg: Config, home: string, repo: string) {
  const name = checkedRepo(repo)
  if (cfg.areas) {
    const pointer = await findPointer(cfg, home, name)
    if (pointer) {
      const abs = path.isAbsolute(pointer.path) ? pointer.path : path.resolve(home, pointer.path)
      return { name: pointer.name, path: abs, fromPointer: true as const }
    }
  }
  for (const root of repoRoots(cfg)) {
    const at = path.resolve(home, root, name)
    if (await exists(at)) return { name, path: at, fromPointer: false as const }
  }
  const fallback = path.resolve(home, repoRoots(cfg)[0] ?? "repos", name)
  return { name, path: fallback, fromPointer: false as const }
}

// The repository a file belongs to: nearest parent with a .git entry.
async function repoDirOf(file: string) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (await exists(path.join(dir, ".git"))) return dir
    if (dir === path.dirname(dir)) return undefined
  }
}

// Existing wiki maps for the repositories touched by absolute file paths. Missing maps are omitted.
export async function mapsForPaths(cfg: Pick<Config, "wikiPath">, home: string, paths: readonly string[]) {
  const names = new Set<string>()
  for (const file of paths) {
    const repo = await repoDirOf(file)
    if (repo) names.add(path.basename(repo))
  }
  const found: { repo: string; file: string; rel: string }[] = []
  for (const repo of [...names].sort()) {
    const file = mapFile(cfg, home, repo)
    if (!(await exists(file))) continue
    const rel = path.relative(home, file).split(path.sep).join("/")
    found.push({ repo, file, rel })
  }
  return found
}

export async function writeMap(
  cfg: Pick<Config, "wikiPath" | "mapMaxLines">,
  store: Store,
  input: MapInput,
): Promise<MapResult> {
  const repo = checkedRepo(input.repo)
  const content = String(input.content ?? "")
  if (!content.trim())
    throw new Error(`Map for ${repo} is empty. Pass compact markdown: layout and entry points, no code dumps.`)
  const lines = lineCount(content)
  const cap = mapMaxLines(cfg)
  if (lines > cap)
    throw new Error(
      `The map for ${repo} is ${lines} lines; the limit is ${cap}. Shorten it (layout and entry points only, no code dumps) and call repo_map again.`,
    )
  const file = mapFile(cfg, store.home, repo)
  await mkdir(path.dirname(file), { recursive: true })
  const before = await readFile(file, "utf8").catch(() => undefined)
  const body = content.endsWith("\n") ? content : `${content}\n`
  const same = before === body
  if (!same) await writeFile(file, body)
  return { repo, file, lines, same }
}

export function formatMap(result: MapResult, home: string) {
  const rel = path.relative(home, result.file).split(path.sep).join("/")
  return `Map: ${result.repo} (${result.lines} lines) → ${rel}\n${result.same ? "Already recorded" : "Recorded"}. Navigation only; not evidence for a gather.`
}

export function mapTool(cfg: Config, store: Store) {
  const cap = mapMaxLines(cfg)
  const wiki = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  return {
    name: "repo_map",
    description:
      `Write a compact sub-repo map to ${wiki}/maps/<repo>.md (at most ${cap} lines: layout and entry points, no code dumps). Refuses when over the line cap. Used after scout "[map] <repo>"; gather does not require a map.`,
    input: {
      type: "object",
      properties: {
        repo: {
          type: "string",
          description: "Sub-repo name (clone folder or area pointer name), for example app",
        },
        content: {
          type: "string",
          description: `Compact markdown map, at most ${cap} lines. Layout and entry points only; no code dumps.`,
        },
      },
      required: ["repo", "content"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as MapInput
      const result = await writeMap(cfg, store, input)
      return { content: formatMap(result, store.home) }
    },
  }
}
