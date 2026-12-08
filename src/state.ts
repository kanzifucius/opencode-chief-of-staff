import { execFile } from "node:child_process"
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { repoRoots, type Config } from "./config.ts"

const run = promisify(execFile)

export const exists = (p: string) => stat(p).then(() => true, () => false)
export const isTaskId = (id: string) => /^[A-Za-z0-9][\w.-]*$/.test(id)
export const real = (p: string) => realpath(p).catch(() => path.resolve(p))
export const inside = (parent: string, child: string) => {
  const rel = path.relative(parent, child)
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}
export const covers = (parent: string, child: string) => parent === child || inside(parent, child)

// A path shown to the user, relative to the home repo when that stays readable.
export function fromHome(home: string, target: string) {
  const rel = path.relative(home, target)
  if (!rel) return "the home repo"
  return rel.split(path.sep).join("/")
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
  // task_worktree writes this into the worktree's git dir when the worktree sits outside the home repo.
  const gitdir = await git(here, "rev-parse", "--absolute-git-dir").catch(() => "")
  if (gitdir) {
    const marked = (await readFile(path.join(gitdir, "chief-home"), "utf8").catch(() => "")).trim()
    if (marked) return { here, home: await real(marked) }
  }
  const roots = repoRoots(cfg)
  for (let dir = path.dirname(here); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (!roots.some((root) => covers(path.resolve(dir, root), here))) continue
    for (const marker of ["opencode.jsonc", "opencode.json", ".opencode"])
      if (await exists(path.join(dir, marker))) return { here, home: dir }
  }
  const outside = roots.some((root) => path.isAbsolute(root) && covers(root, here))
  return { here, home: outside ? undefined : here }
}

export type Store = ReturnType<typeof openStore>

// Pick the working-state folder. An explicit stateDir wins; otherwise keep legacy `state/` when present.
export async function resolveStateDir(home: string, cfg: Pick<Config, "stateDir">): Promise<string> {
  const given = (cfg.stateDir ?? "").trim().replace(/\\/g, "/").replace(/\/$/, "")
  if (given) return given
  if (await exists(path.join(home, "state"))) return "state"
  return ".chief"
}

// The plugin's working files, all under <home>/<stateDir>.
export function openStore(home: string, stateDir = ".chief") {
  const root = stateDir.trim().replace(/\\/g, "/").replace(/\/$/, "") || ".chief"
  const file = (...parts: string[]) => path.join(home, root, ...parts)
  return {
    home,
    stateDir: root,
    file,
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
