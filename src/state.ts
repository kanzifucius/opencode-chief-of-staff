import { execFile } from "node:child_process"
import { appendFile, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { Config } from "./config.ts"

const run = promisify(execFile)

export const exists = (p: string) => stat(p).then(() => true, () => false)
export const isTaskId = (id: string) => /^[A-Za-z0-9][\w.-]*$/.test(id)
export const real = (p: string) => realpath(p).catch(() => path.resolve(p))
export const inside = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

// Runs git in a directory and returns its trimmed output. Fails with git's own message.
export async function git(cwd: string, ...args: string[]) {
  try {
    return (await run("git", ["-C", cwd, ...args])).stdout.trim()
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim() || String(error)
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${detail}`)
  }
}

// The home repo for a plugin instance. A session moved into a sub-repo worktree gets its own instance,
// whose location is the worktree; the home repo is then the directory above the sub-repo root.
export async function findHome(location: string, cfg: Config) {
  const here = await real(location)
  if (cfg.home) return { here, home: await real(path.resolve(here, cfg.home)) }
  for (let dir = path.dirname(here); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (!inside(path.resolve(dir, cfg.subRepoRoot), here)) continue
    for (const marker of ["opencode.jsonc", "opencode.json", ".opencode"])
      if (await exists(path.join(dir, marker))) return { here, home: dir }
  }
  return { here, home: path.isAbsolute(cfg.subRepoRoot) && inside(cfg.subRepoRoot, here) ? undefined : here }
}

export type Store = ReturnType<typeof openStore>

// The plugin's files, all under <home>/state.
export function openStore(home: string) {
  const file = (...parts: string[]) => path.join(home, "state", ...parts)
  return {
    home,
    file,
    async record(entry: Record<string, unknown>) {
      await mkdir(file(), { recursive: true })
      await appendFile(file("routing.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n")
    },
    async log() {
      const text = await readFile(file("routing.jsonl"), "utf8").catch(() => "")
      return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    },
    load<T>(kind: string, task: string) {
      return readFile(file(kind, `${task}.json`), "utf8").then((text) => JSON.parse(text) as T, () => undefined)
    },
    async all<T>(kind: string) {
      const names = await readdir(file(kind)).catch(() => [] as string[])
      const found = await Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => readFile(file(kind, n), "utf8").then((text) => JSON.parse(text) as T)))
      return found
    },
    remove(kind: string, task: string) {
      return rm(file(kind, `${task}.json`), { force: true })
    },
    async save(kind: string, task: string, value: unknown) {
      await mkdir(file(kind), { recursive: true })
      await writeFile(file(kind, `${task}.json`), JSON.stringify(value, null, 2) + "\n")
    },
  }
}
