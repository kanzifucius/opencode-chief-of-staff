import { readFile } from "node:fs/promises"
import path from "node:path"
import { repoRoots, type Config } from "../config/resolve.ts"
import { exists, git as runGit, type Store } from "../store/paths.ts"
import { renderTemplate } from "../templates.ts"
import { findOrphans, isPlaceholderUrl, orphanYaml, sameRemote } from "./clone.ts"
import { loadAreas, splitFrontMatter, type AreaInfo, type RepoPointer } from "./areas.ts"

// Read-only: nothing here writes an area file. The chief applies a proposed edit only after the user approves it.

export const STALE_NOTES_DAYS = 90
export const MAX_AREA_LINES = 150
const DAY = 86_400_000

export type Severity = "error" | "warning" | "info"

export type AuditProblem = {
  severity: Severity
  check: string
  area?: string
  repo?: string
  // Area file (relative to home) and 1-based line the problem points at, when known.
  file?: string
  line?: number
  message: string
  fix: string
}

// One change to an area file: remove the listed lines starting at `line` (1-based), or insert after it when nothing is removed.
export type ProposedChange = { line: number; remove: string[]; add: string[] }
export type ProposedEdit = { file: string; changes: ProposedChange[]; note?: string }
export type AuditResult = { problems: AuditProblem[]; edits: ProposedEdit[] }

export type GitFn = (cwd: string, ...args: string[]) => Promise<string>
export type AuditOptions = { area?: string; now?: number; git?: GitFn }

const NO_AREA_FILE = "(no area file yet)"

function abs(home: string, rel: string) {
  return path.isAbsolute(rel) ? rel : path.resolve(home, rel)
}

// Lines of a repo entry in the front matter: the `- name:` line and the last line before the next entry or key.
function entryRange(lines: string[], name: string) {
  const start = lines.findIndex((l) => new RegExp(`^\\s*-\\s*name:\\s*["']?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*$`).test(l))
  if (start < 0) return undefined
  let end = start
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*-\s*name:/.test(lines[i]) || /^\S/.test(lines[i])) break
    end = i
  }
  const indent = `${/^(\s*)/.exec(lines[start])![1]}  `
  const keyLine = (key: string) => {
    for (let i = start; i <= end; i++) if (new RegExp(`^\\s*(?:-\\s*)?${key}:`).test(lines[i])) return i
    return -1
  }
  return { start, end, indent, keyLine }
}

function scriptsOf(pkg: string): Set<string> {
  try {
    return new Set(Object.keys((JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts ?? {}))
  } catch {
    return new Set()
  }
}

async function missingCheck(dir: string, command: string): Promise<string | undefined> {
  const read = (name: string) => readFile(path.join(dir, name), "utf8").catch(() => undefined)
  const npm = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?([\w:.-]+)/.exec(command.trim())
  if (npm && !/^(?:install|ci|i|add|exec|x|dlx)$/.test(npm[1])) {
    const script = npm[1]
    const pkg = await read("package.json")
    if (pkg === undefined) return `no package.json for script "${script}"`
    if (!scriptsOf(pkg).has(script)) return `package.json has no script "${script}"`
    return undefined
  }
  const task = /^task\s+([\w:.-]+)/.exec(command.trim())
  if (task) {
    const file = (await read("Taskfile.yml")) ?? (await read("Taskfile.yaml"))
    if (file === undefined) return `no Taskfile for target "${task[1]}"`
    if (!new RegExp(`^\\s+${task[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`, "m").test(file)) return `Taskfile has no task "${task[1]}"`
    return undefined
  }
  const make = /^make\s+([\w.-]+)/.exec(command.trim())
  if (make) {
    const file = await read("Makefile")
    if (file === undefined) return `no Makefile for target "${make[1]}"`
    if (!new RegExp(`^${make[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`, "m").test(file)) return `Makefile has no target "${make[1]}"`
  }
  return undefined
}

const PATH_TOKEN = /(?:^|[\s`'"(,])((?:[\w.@-]+\/)+[\w.-]*\.\w+)(?=$|[\s`'"),.;:])/g

function pathsIn(notes: string) {
  const text = notes.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ").replace(/\b[\w.-]+@[\w.-]+:\S+/g, " ")
  return [...text.matchAll(PATH_TOKEN)].map((m) => m[1]).filter((p) => !p.startsWith("/") && !p.includes(".."))
}

export async function auditAreas(cfg: Config, home: string, options: AuditOptions = {}): Promise<AuditResult> {
  const git = options.git ?? runGit
  const now = options.now ?? Date.now()
  const loaded = await loadAreas(cfg, home)
  const areas = loaded.areas.filter((a) => !options.area || a.name === options.area)
  if (options.area && !areas.length) {
    throw new Error(`No area "${options.area}". Known: ${loaded.areas.map((a) => a.name).join(", ") || "(none)"}.`)
  }
  const problems: AuditProblem[] = []
  const changes = new Map<string, ProposedChange[]>()
  const add = (p: AuditProblem, change?: ProposedChange) => {
    problems.push(p)
    if (change && p.file) changes.set(p.file, [...(changes.get(p.file) ?? []), change])
  }
  const fileOf = new Map(areas.map((a) => [a.file, a.name]))

  // Structure: parser issues (unknown keys, invalid values, duplicates, format).
  for (const issue of loaded.issues) {
    if (options.area && !fileOf.has(issue.file)) continue
    const severity: Severity = issue.kind === "unknown-key" || issue.kind === "invalid-value" ? "warning" : "error"
    const fix =
      issue.kind === "unknown-key" ? "Remove the key, or move its content into notes."
      : issue.kind === "invalid-value" ? "Make the value a single-line string."
      : issue.kind === "duplicate-repo" ? "Keep the repo in one area file and remove it from the others."
      : "Rewrite the file to YAML front matter with a repos: list (see repo_index)."
    add({ severity, check: `structure:${issue.kind}`, area: fileOf.get(issue.file), file: issue.file, message: issue.detail, fix })
  }

  for (const area of areas) await auditArea(area)

  async function auditArea(area: AreaInfo) {
    const text = await readFile(abs(home, area.file), "utf8").catch(() => undefined)
    if (text === undefined) return
    const lines = text.split("\n")
    const split = splitFrontMatter(text)
    if (!split) return
    if (area.repos.length || /^summary:/m.test(split.matter)) {
      if (!/^summary:/m.test(split.matter)) {
        add(
          { severity: "warning", check: "structure:missing-summary", area: area.name, file: area.file, line: 1, message: `Area ${area.name} has no summary: in its front matter.`, fix: "Add a one-line summary: so the AGENTS.md area list can describe it." },
          { line: 1, remove: [], add: ["summary: TODO one line on what this area covers"] },
        )
      }
    }
    if (lines.length > MAX_AREA_LINES) {
      add({ severity: "info", check: "size", area: area.name, file: area.file, message: `${area.file} is ${lines.length} lines (over ${MAX_AREA_LINES}).`, fix: "Trim prose, or split the area into two area files." })
    }

    // Prose paragraphs that are about exactly one repo of the area.
    if (area.repos.length >= 2) {
      const close = lines.findIndex((l, i) => i > 0 && l.trim() === "---")
      let i = close + 1
      while (i < lines.length) {
        if (!lines[i].trim() || /^\s*(#|[-*>|]|```)/.test(lines[i])) { i++; continue }
        const from = i
        while (i < lines.length && lines[i].trim() && !/^\s*(#|```)/.test(lines[i])) i++
        const para = lines.slice(from, i)
        const joined = para.join(" ")
        const named = area.repos.filter((r) => new RegExp(`(^|[^\\w-])${r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w-])`).test(joined))
        if (named.length !== 1) continue
        const repo = named[0]
        const entry = entryRange(lines, repo.name)
        const quoted = JSON.stringify(joined.trim())
        const addLines = entry
          ? entry.keyLine("notes") >= 0
            ? [`${entry.indent}# merge into notes: ${quoted}`]
            : [`${entry.indent}notes: ${quoted}`]
          : []
        add(
          { severity: "info", check: "prose-single-repo", area: area.name, repo: repo.name, file: area.file, line: from + 1, message: `A paragraph at ${area.file}:${from + 1} is only about ${repo.name}.`, fix: `Move it into notes: on ${repo.name} and delete the paragraph.` },
          entry ? { line: from + 1, remove: para, add: [] } : undefined,
        )
        if (entry) changes.get(area.file)!.push({ line: entry.keyLine("notes") >= 0 ? entry.keyLine("notes") + 1 : entry.start + 1, remove: [], add: addLines })
      }
    }

    for (const repo of area.repos) await auditRepo(area, repo, lines)
  }

  async function auditRepo(area: AreaInfo, repo: RepoPointer, lines: string[]) {
    const entry = entryRange(lines, repo.name)
    const base = { area: area.name, repo: repo.name, file: area.file }
    if (!repo.purpose) {
      add(
        { ...base, severity: "warning", check: "structure:missing-purpose", line: entry ? entry.start + 1 : undefined, message: `Repo ${repo.name} has no purpose:.`, fix: "Add a one-line purpose: saying what the repo is for." },
        entry ? { line: entry.start + 1, remove: [], add: [`${entry.indent}purpose: TODO one line on what this repo is for`] } : undefined,
      )
    }
    const dir = abs(home, repo.path)
    if (!(await exists(dir))) {
      add({ ...base, severity: "warning", check: "repo-on-disk", line: entry ? entry.start + 1 : undefined, message: `${repo.name} is not on disk at ${repo.path}.`, fix: repo.clone ? "Run /chief clone, or correct path:." : "Correct path:, or add clone: and run /chief clone." })
      return
    }
    if (!(await exists(path.join(dir, ".git")))) {
      add({ ...base, severity: "warning", check: "repo-on-disk", line: entry ? entry.start + 1 : undefined, message: `${repo.path} exists but is not a git repo.`, fix: "Check path:, or re-clone the repo." })
      return
    }
    // Remote and branch.
    const origin = await git(dir, "remote", "get-url", "origin").catch(() => undefined)
    if (repo.clone && !isPlaceholderUrl(repo.clone)) {
      const cloneAt = entry?.keyLine("clone") ?? -1
      if (origin === undefined) {
        add({ ...base, severity: "warning", check: "clone-vs-origin", line: cloneAt >= 0 ? cloneAt + 1 : undefined, message: `${repo.name} has no origin remote, but the area file says clone: ${repo.clone}.`, fix: "Add the origin remote, or remove clone:." })
      } else if (!sameRemote(repo.clone, origin)) {
        add(
          { ...base, severity: "warning", check: "clone-vs-origin", line: cloneAt >= 0 ? cloneAt + 1 : undefined, message: `clone: ${repo.clone} differs from origin ${origin}.`, fix: `Set clone: to ${origin} (or fix the remote).` },
          cloneAt >= 0 ? { line: cloneAt + 1, remove: [lines[cloneAt]], add: [`${entry!.indent}clone: ${origin}`] } : undefined,
        )
      }
    }
    if (repo.branch) {
      const found = await git(dir, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${repo.branch}`).then(() => true, () => false)
      if (!found) {
        add({ ...base, severity: "warning", check: "branch", line: (entry?.keyLine("branch") ?? -1) >= 0 ? entry!.keyLine("branch") + 1 : undefined, message: `Branch ${repo.branch} is not on origin (as last fetched).`, fix: "Fix branch:, or run git fetch and audit again." })
      }
    }

    // Notes: stale by git date, and paths that no longer exist.
    const notesAt = entry?.keyLine("notes") ?? -1
    if (repo.notes && notesAt >= 0) {
      const blame = await git(home, "blame", "--porcelain", "-L", `${notesAt + 1},${notesAt + 1}`, "--", area.file).catch(() => undefined)
      const written = blame ? Number(/^author-time (\d+)$/m.exec(blame)?.[1]) * 1000 : NaN
      if (Number.isFinite(written) && now - written > STALE_NOTES_DAYS * DAY) {
        const head = Number(await git(dir, "log", "-1", "--format=%ct").catch(() => "")) * 1000
        if (Number.isFinite(head) && head > written) {
          const days = Math.floor((now - written) / DAY)
          add(
            { ...base, severity: "warning", check: "stale-notes", line: notesAt + 1, message: `notes for ${repo.name} were last committed ${days} days ago and the repo has newer commits.`, fix: "Re-read the notes against the repo, then update or confirm them." },
            { line: notesAt, remove: [], add: [`${entry!.indent}# review: notes last committed ${new Date(written).toISOString().slice(0, 10)}; ${repo.name} has newer commits`] },
          )
        }
      }
      for (const file of pathsIn(repo.notes)) {
        if (await exists(path.join(dir, file))) continue
        add(
          { ...base, severity: "warning", check: "notes-missing-path", line: notesAt + 1, message: `notes for ${repo.name} name ${file}, which is not in the repo.`, fix: `Correct or remove ${file} in notes.` },
          { line: notesAt, remove: [], add: [`${entry!.indent}# review: notes name ${file}, which is not in ${repo.name}`] },
        )
      }
    }

    // checks: commands with no script or target behind them.
    if (repo.checks) {
      const at = entry?.keyLine("checks") ?? -1
      for (const command of repo.checks.split("&&").map((c) => c.trim()).filter(Boolean)) {
        const why = await missingCheck(dir, command)
        if (why) add({ ...base, severity: "info", check: "checks-command", line: at >= 0 ? at + 1 : undefined, message: `checks runs "${command}", but ${why}.`, fix: "Correct the command in checks:." })
      }
    }
  }

  // Coverage: git repos under the repo roots that no area names.
  if (!options.area) {
    const orphans = await findOrphans(cfg, home, loaded.all)
    if (orphans.length) {
      const root = (repoRoots(cfg)[0] ?? "repos").replace(/\\/g, "/")
      for (const orphan of orphans) {
        add({ severity: "info", check: "coverage", repo: orphan.name, message: `${orphan.path} is a git repo that no area file names.`, fix: "Add it under repos: in the area it belongs to (draft below)." })
      }
      const yaml = orphanYaml(orphans, root).split("\n")
      changes.set(NO_AREA_FILE, [{ line: 0, remove: [], add: yaml }])
    }
  }

  const edits: ProposedEdit[] = []
  for (const file of new Set(problems.map((p) => p.file ?? (p.check === "coverage" ? NO_AREA_FILE : undefined)).filter((f): f is string => !!f))) {
    const list = (changes.get(file) ?? []).sort((a, b) => a.line - b.line)
    edits.push({ file, changes: list, note: list.length ? undefined : "No mechanical edit; apply the suggested fixes by hand." })
  }
  return { problems, edits }
}

const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 }

export function formatAudit(result: AuditResult) {
  if (!result.problems.length) return "Area audit: no problems found."
  const out = [`Area audit: ${result.problems.length} problem(s). Nothing was written; apply edits only after the user approves.`, "", "## Problems"]
  for (const p of [...result.problems].sort((a, b) => ORDER[a.severity] - ORDER[b.severity])) {
    const where = [p.area && `area ${p.area}`, p.repo && `repo ${p.repo}`, p.file && `${p.file}${p.line ? `:${p.line}` : ""}`].filter(Boolean).join(", ")
    out.push(`- [${p.severity}] ${p.check}${where ? ` (${where})` : ""}: ${p.message} Fix: ${p.fix}`)
  }
  out.push("", "## Proposed edits")
  for (const edit of result.edits) {
    out.push("", `### ${edit.file}`, edit.note ?? "")
    for (const c of edit.changes) {
      out.push(c.remove.length ? `@@ line ${c.line}${c.remove.length > 1 ? `-${c.line + c.remove.length - 1}` : ""} @@` : `@@ after line ${c.line} @@`)
      out.push(...c.remove.map((l) => `-${l}`), ...c.add.map((l) => `+${l}`))
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n")
}

export function auditTool(cfg: Config, store: Store) {
  return {
    name: "areas_audit",
    description: renderTemplate("tools/audit.md"),
    input: {
      type: "object",
      properties: { area: { type: "string", description: renderTemplate("tools/audit-area.md") } },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { area?: string }
      return { content: formatAudit(await auditAreas(cfg, store.home, { area: input.area })) }
    },
  }
}

const AUDIT_USAGE = "/chief-audit takes an optional area name. Nothing was audited."

// /chief-audit: runs the same audit as areas_audit and asks the chief to present it. Never edits an area file.
export function auditCommand(
  cfg: Config,
  store: Store | undefined,
  say: (sessionID: string, text: string, delivery?: "steer" | "queue") => Promise<void>,
) {
  return {
    name: "chief-audit",
    description:
      "Audit the area files (areas_audit): structure, repos on disk, remotes, stale notes, coverage and checks. Pass an area name to audit one area. Presents problems and proposed edits, and applies nothing without your approval.",
    execute: async (input: { sessionID: string; delivery?: "steer" | "queue"; prompt?: { text?: string } }) => {
      const { sessionID, delivery } = input
      const area = input.prompt?.text?.trim() || undefined
      if (area && /\s/.test(area)) return say(sessionID, AUDIT_USAGE, delivery)
      if (!store || !cfg.areas) return say(sessionID, "Area audit reads area files, and there is no home repo or features.areas is off. Nothing was audited.", delivery)
      try {
        const report = formatAudit(await auditAreas(cfg, store.home, { area }))
        await say(
          sessionID,
          `Output of areas_audit${area ? ` for ${area}` : ""}. Present the problems grouped by severity and each proposed edit per area file to the user. Do not edit any area file until the user approves the edits.\n\n${report}`,
          delivery,
        )
      } catch (error) {
        await say(sessionID, `chief-audit failed: ${error instanceof Error ? error.message : String(error)}`, delivery)
      }
    },
  }
}
