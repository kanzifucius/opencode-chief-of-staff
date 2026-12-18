import { mkdir, readdir, stat } from "node:fs/promises"
import path from "node:path"
import { repoRoots, type Config } from "../config/resolve.ts"
import { runFile } from "../store/exec.ts"
import { exists, git, real, type Store } from "../store/paths.ts"
import { renderTemplate } from "../templates.ts"
import { formatAreaIssues, loadAreas, type AreaIssue, type RepoPointer } from "./areas.ts"

export type CloneStatus =
  "cloned" | "would-clone" | "present" | "mismatch" | "not-git" | "no-clone-url" | "placeholder" | "outside" | "failed"

export type CloneResult = {
  name: string
  area: string
  path: string
  status: CloneStatus
  detail?: string
  // Set on cloned and present repos that have no AGENTS.md at the root.
  noAgentsMd?: boolean
  // The pointer has no purpose: line, so the chief cannot tell what the repo is for.
  noPurpose?: boolean
}

export type Orphan = { name: string; path: string; origin?: string }

export type CloneReport = {
  target: string
  results: CloneResult[]
  issues: AreaIssue[]
  duplicates: string[]
  orphans: Orphan[]
}

export type CloneOptions = {
  // An area name or a repo name. Empty clones every pointer.
  target?: string
  // Lists what would be cloned without running git clone.
  dryRun?: boolean
  concurrency?: number
}

const CONCURRENCY = 4
// Example hosts from the packaged area template. Never cloned.
const PLACEHOLDER =
  /^(?:https?:\/\/|git@|ssh:\/\/(?:[^@/]+@)?)(?:[^/]*\.)?example\.(?:com|org|net)(?:[:/]|$)|^https?:\/\/github\.com\/example\//i

export function isPlaceholderUrl(url: string) {
  return PLACEHOLDER.test(url.trim())
}

// Compares remote URLs loosely: case of host, user part, a trailing .git or slash, and scp versus ssh form.
export function sameRemote(a: string, b: string) {
  return normaliseRemote(a) === normaliseRemote(b)
}

function normaliseRemote(url: string) {
  let value = url.trim()
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(value)
  if (scp && !/^[a-z]+:\/\//i.test(value)) value = `ssh://${scp[1]}/${scp[2]}`
  value = value.replace(/^[a-z+]+:\/\//i, (scheme) => scheme.toLowerCase())
  value = value.replace(/^([a-z+]+:\/\/)[^@/]+@/i, "$1")
  value = value.replace(
    /^([a-z+]+:\/\/)([^/]+)/i,
    (_all, scheme: string, host: string) => `${scheme}${host.toLowerCase()}`,
  )
  value = value.replace(/^(?:https?|ssh|git):\/\//, "")
  value = value.replace(/\/+$/, "").replace(/\.git$/, "")
  return value
}

function inside(parent: string, child: string) {
  const rel = path.relative(parent, child)
  return !rel.startsWith("..") && !path.isAbsolute(rel)
}

// realpath of the nearest folder that exists, plus the rest. Keeps symlinked homes comparable for paths not cloned yet.
async function settle(target: string): Promise<string> {
  const abs = path.resolve(target)
  if (await exists(abs)) return real(abs)
  const parent = path.dirname(abs)
  if (parent === abs) return abs
  return path.join(await settle(parent), path.basename(abs))
}

async function isDirectory(target: string) {
  return stat(target).then(
    (s) => s.isDirectory(),
    () => false,
  )
}

async function originOf(dir: string) {
  return git(dir, "remote", "get-url", "origin").catch(() => undefined)
}

async function inspectExisting(
  pointer: RepoPointer,
  target: string,
): Promise<Pick<CloneResult, "status" | "detail" | "noAgentsMd">> {
  if (!(await exists(path.join(target, ".git")))) {
    return {
      status: "not-git",
      detail: "folder exists but is not a git repository; left as it is",
    }
  }
  const noAgentsMd = !(await exists(path.join(target, "AGENTS.md")))
  const origin = await originOf(target)
  if (pointer.clone && !isPlaceholderUrl(pointer.clone) && origin && !sameRemote(origin, pointer.clone)) {
    return {
      status: "mismatch",
      detail: `origin is ${origin}, the area file says ${pointer.clone}; left as it is`,
      noAgentsMd,
    }
  }
  return { status: "present", noAgentsMd }
}

async function cloneOne(
  pointer: RepoPointer,
  target: string,
): Promise<Pick<CloneResult, "status" | "detail" | "noAgentsMd">> {
  const args = ["clone"]
  if (pointer.branch) args.push("--branch", pointer.branch)
  args.push("--", pointer.clone!, path.basename(target))
  try {
    await mkdir(path.dirname(target), { recursive: true })
    await runFile("git", ["-C", path.dirname(target), ...args], {
      env: { GCM_INTERACTIVE: "never", GIT_ASKPASS: "" },
    })
  } catch (error) {
    const detail =
      (error as { stderr?: string }).stderr?.trim().split(/\r?\n/).at(-1) ||
      (error instanceof Error ? error.message : String(error))
    return { status: "failed", detail }
  }
  return {
    status: "cloned",
    noAgentsMd: !(await exists(path.join(target, "AGENTS.md"))),
  }
}

async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const out: R[] = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await work(items[index]!)
    }
  })
  await Promise.all(runners)
  return out
}

// Folders under the repo roots that no area pointer names. Task worktree folders ({repo}.wt) are skipped.
export async function findOrphans(cfg: Config, home: string, pointers: RepoPointer[]) {
  const known = new Set<string>()
  for (const pointer of pointers) {
    const abs = path.isAbsolute(pointer.path) ? pointer.path : path.resolve(home, pointer.path)
    known.add(await settle(abs))
  }
  const orphans: Orphan[] = []
  for (const root of repoRoots(cfg)) {
    const dir = await real(path.resolve(home, root))
    const names = await readdir(dir).catch(() => [] as string[])
    for (const name of names.sort()) {
      if (name.startsWith(".") || name.endsWith(".wt")) continue
      const at = path.join(dir, name)
      if (!(await isDirectory(at)) || known.has(await real(at))) continue
      if (!(await exists(path.join(at, ".git")))) continue
      orphans.push({
        name,
        path: path.relative(home, at).split(path.sep).join("/"),
        origin: await originOf(at),
      })
    }
  }
  return orphans
}

export async function cloneRepos(cfg: Config, store: Store, options: CloneOptions = {}): Promise<CloneReport> {
  const home = store.home
  const target = (options.target ?? "").trim()
  const loaded = await loadAreas(cfg, home)

  const seen = new Map<string, string>()
  const duplicates: string[] = []
  for (const area of loaded.areas) {
    for (const repo of area.repos) {
      const first = seen.get(repo.name)
      if (first && first !== area.file)
        duplicates.push(`${repo.name} is in ${first} and ${area.file}; the first one is used`)
      else seen.set(repo.name, area.file)
    }
  }

  let pointers = loaded.all
  if (target) {
    const area = loaded.areas.find((a) => a.name === target)
    if (area) pointers = loaded.all.filter((r) => r.area === area.name)
    else {
      const one = loaded.all.find((r) => r.name === target || path.basename(r.path) === target)
      if (!one) {
        throw new Error(
          `No area or repo named "${target}". Areas: ${loaded.areas.map((a) => a.name).join(", ") || "(none)"}. ` +
            "Add the repo under repos: in an area file, or call without a target to clone every pointer.",
        )
      }
      pointers = [one]
    }
  }

  const roots = await Promise.all(repoRoots(cfg).map((root) => real(path.resolve(home, root))))
  const realHome = await real(home)
  const results = await pool(pointers, options.concurrency ?? CONCURRENCY, async (pointer): Promise<CloneResult> => {
    const abs = path.isAbsolute(pointer.path) ? pointer.path : path.resolve(home, pointer.path)
    const at = await real(abs)
    const base = {
      name: pointer.name,
      area: pointer.area,
      path: pointer.path,
      ...(pointer.purpose ? {} : { noPurpose: true }),
    }
    if (!inside(realHome, at) && !roots.some((root) => inside(root, at))) {
      return {
        ...base,
        status: "outside",
        detail: "path is outside the home repo; clone it yourself",
      }
    }
    if (await exists(at)) return { ...base, ...(await inspectExisting(pointer, at)) }
    if (!pointer.clone)
      return {
        ...base,
        status: "no-clone-url",
        detail: "add clone: to the area file",
      }
    if (isPlaceholderUrl(pointer.clone))
      return {
        ...base,
        status: "placeholder",
        detail: `${pointer.clone} is the example URL; replace it in ${pointer.source}`,
      }
    if (options.dryRun)
      return {
        ...base,
        status: "would-clone",
        detail: `would clone ${pointer.clone}`,
      }
    return { ...base, ...(await cloneOne(pointer, at)) }
  })

  const orphans = target ? [] : await findOrphans(cfg, home, loaded.all)
  return { target, results, issues: loaded.issues, duplicates, orphans }
}

const LABEL: Record<CloneStatus, string> = {
  cloned: "Cloned",
  "would-clone": "Would clone",
  present: "Already there",
  mismatch: "Origin differs",
  "not-git": "Not a git repo",
  "no-clone-url": "Not cloned",
  placeholder: "Example URL",
  outside: "Outside the home repo",
  failed: "Failed",
}

const ORDER: CloneStatus[] = [
  "cloned",
  "failed",
  "mismatch",
  "not-git",
  "no-clone-url",
  "placeholder",
  "outside",
  "present",
]

export function orphanYaml(orphans: Orphan[], root: string) {
  return [
    "repos:",
    ...orphans.flatMap((orphan) => [
      `  - name: ${orphan.name}`,
      ...(orphan.path === `${root}/${orphan.name}` ? [] : [`    path: ${orphan.path}`]),
      orphan.origin ? `    clone: ${orphan.origin}` : "    # no origin remote",
      "    purpose: TODO one line on what this repo is for",
    ]),
  ].join("\n")
}

export function formatCloneReport(report: CloneReport, cfg: Pick<Config, "subRepoRoot">) {
  const lines: string[] = []
  const scope = report.target ? ` for ${report.target}` : ""
  if (!report.results.length) lines.push(`No repo pointers${scope}. Add repos: to an area file first.`)
  else {
    const counts = ORDER.map((status) => [status, report.results.filter((r) => r.status === status).length] as const)
      .filter(([, count]) => count)
      .map(([status, count]) => `${count} ${LABEL[status].toLowerCase()}`)
    lines.push(`Repos${scope}: ${counts.join(", ")}.`)
    for (const status of ORDER) {
      const group = report.results.filter((r) => r.status === status)
      if (!group.length || status === "present") continue
      lines.push(`${LABEL[status]}:`)
      for (const r of group) lines.push(`- ${r.name} (${r.area}) → ${r.path}${r.detail ? `: ${r.detail}` : ""}`)
    }
  }
  const bare = report.results.filter((r) => r.noAgentsMd).map((r) => r.name)
  if (bare.length)
    lines.push(`No AGENTS.md yet: ${bare.join(", ")}. Send scout \`[map] <repo>\` before the first task there.`)
  const vague = report.results.filter((r) => r.noPurpose).map((r) => r.name)
  if (vague.length)
    lines.push(
      `No purpose: line yet: ${vague.join(", ")}. Add one line on what each repo is for to its area file, so the chief picks the right repo.`,
    )
  for (const duplicate of report.duplicates) lines.push(`Duplicate pointer: ${duplicate}.`)
  if (report.orphans.length) {
    const root = (repoRoots(cfg as Config)[0] ?? "repos").replace(/\\/g, "/")
    lines.push(
      `Not in any area file: ${report.orphans.map((o) => o.name).join(", ")}. Add them to an area file if they belong to this home repo:`,
      "",
      orphanYaml(report.orphans, root),
    )
  }
  const migration = formatAreaIssues(report.issues)
  if (migration) lines.push("", migration)
  return lines.join("\n")
}

// Counts pointers and how many are not on disk yet. Cheap: no git calls.
export async function pointerSummary(cfg: Config, home: string) {
  const loaded = await loadAreas(cfg, home)
  let missing = 0
  let placeholders = 0
  for (const pointer of loaded.all) {
    const abs = path.isAbsolute(pointer.path) ? pointer.path : path.resolve(home, pointer.path)
    if (await exists(abs)) continue
    if (pointer.clone && isPlaceholderUrl(pointer.clone)) placeholders++
    else missing++
  }
  return {
    areas: loaded.areas.length,
    pointers: loaded.all.length,
    missing,
    placeholders,
    loaded,
  }
}

export function cloneTool(cfg: Config, store: Store) {
  return {
    name: "repo_clone",
    description: renderTemplate("tools/clone.md"),
    input: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: renderTemplate("tools/clone-target.md"),
        },
        dryRun: {
          type: "boolean",
          description: renderTemplate("tools/clone-dry-run.md"),
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { target?: string; dryRun?: boolean }
      const report = await cloneRepos(cfg, store, {
        target: input.target,
        dryRun: input.dryRun === true,
      })
      return { content: formatCloneReport(report, cfg) }
    },
  }
}
