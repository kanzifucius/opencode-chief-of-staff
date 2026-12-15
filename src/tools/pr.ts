import { completionBlock } from "../policy/completion.ts"
import { mandatoryBlock } from "../policy/finish.ts"
import { readOptional } from "../store/optional.ts"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { reviewComplete } from "../policy/review.ts"
import { findSessionBrief, resolveTaskBrief } from "../store/sessions.ts"
import { escapeRegExp, exists, git as defaultGit, isTaskId, type Store } from "../store/paths.ts"
import { legacyBriefPath, reportPath } from "../store/layout.ts"
import { factsFor, isPrLabel, loadTask, upsertTask, withTaskLock, type TaskFile } from "../store/tasks.ts"
import { finishVerifyRequired, reviewRequired } from "../policy/finish.ts"
import { loadWorktree, type Worktree } from "../store/worktrees.ts"

import { runFile as runFile } from "../store/exec.ts"

export const DEFAULT_BRANCHES = new Set(["main", "master"])

export type PrRun = {
  code: number
  stdout: string
  stderr: string
}

export type PrRunner = (command: string, args: readonly string[], cwd: string) => Promise<PrRun>

export type PrAsk = (detail: {
  command: string
  title: string
  body: string
  branch: string
  base: string
  sessionID?: string
  agent?: string
}) => Promise<void>

export type PrOptions = {
  git?: typeof defaultGit
  run?: PrRunner
  ask?: PrAsk
  which?: (command: string) => Promise<string | undefined>
  now?: () => string
}

export type PrInput = {
  task: string
  title?: string
  body?: string
  // When true, only check gates and print the commands / draft body. No push, and no host create.
  dryRun?: boolean
  // Open as ready-for-review even when pr.draft is true in config.
  ready?: boolean
  // Skip verify/review/findings gates (still refuses dirty trees, default-branch push, force).
  force?: boolean
  // Optional OpenCode session id. Prefer omitting this so the tool uses the calling session.
  session?: string
}

export type PrContext = {
  sessionID?: string
  agent?: string
}

export type PrResult = {
  task: string
  mode: "dry-run" | "created" | "existing" | "body-only"
  title: string
  body: string
  branch: string
  base: string
  draft: boolean
  prUrl?: string
  prNumber?: number
  commands: string[]
  notes: string[]
}

function defaultRun(command: string, args: readonly string[], cwd: string): Promise<PrRun> {
  return runFile(command, [...args], { cwd, encoding: "utf8", maxBuffer: 2_000_000 })
    .then((result) => ({ code: 0, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") }))
    .catch((error: { code?: number; stdout?: string; stderr?: string; message?: string }) => ({
      code: typeof error.code === "number" ? error.code : 1,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? error.message ?? ""),
    }))
}

async function defaultWhich(command: string) {
  const result = await defaultRun(process.platform === "win32" ? "where" : "which", [command], process.cwd())
  if (result.code !== 0) return undefined
  const line = result.stdout.trim().split(/\r?\n/).find(Boolean)
  return line || undefined
}

function titleOf(task: TaskFile, briefText: string, given?: string) {
  const trimmed = given?.trim()
  if (trimmed) return trimmed
  if (task.title) {
    const stripped = task.title.replace(new RegExp(`^${escapeRegExp(task.task)}\\s+`), "").trim()
    if (stripped) return stripped
  }
  const heading = /^#\s+(.+)$/m.exec(briefText)?.[1]?.trim()
  if (heading) return heading.replace(new RegExp(`^${escapeRegExp(task.task)}\\s+`), "").trim() || heading
  return task.task
}

function goalOf(briefText: string) {
  return /^Goal:[ \t]*(.+)$/im.exec(briefText)?.[1]?.trim()
}

function scopeOf(briefText: string) {
  return /^Scope:[ \t]*(.+)$/im.exec(briefText)?.[1]?.trim()
}

function acLines(briefText: string) {
  const ac = /^AC:[ \t]*(.+)$/im.exec(briefText)?.[1]?.trim()
  if (!ac) return [] as string[]
  return ac.split(/\s*;\s*|\s*\|\s*/).map((part) => part.trim()).filter(Boolean)
}

function fileTree(paths: string[]) {
  if (!paths.length) return "src/\n└── (see diff against base)"
  const unique = [...new Set(paths.map((item) => item.replace(/\\/g, "/")))].sort()
  const lines = ["touched:"]
  for (const file of unique.slice(0, 24)) lines.push(`- ${file}`)
  if (unique.length > 24) lines.push(`- …(+${unique.length - 24} more)`)
  return lines.join("\n")
}

function doorFor(task: TaskFile) {
  if (task.stakes === "high") return "one-way"
  if (task.complexity?.level === "high") return "one-way"
  return "two-way"
}

function blastFor(task: TaskFile, scope?: string) {
  if (task.stakes === "high") return "high-stakes"
  if (scope && /schema|auth|payment|secret|migrat/i.test(scope)) return "contracts"
  if (task.complexity?.level === "high") return "wide"
  return "local"
}

export function scaffoldPrBody(input: {
  task: TaskFile
  briefText: string
  report?: string
  paths?: string[]
  closes?: boolean
}) {
  const goal = goalOf(input.briefText)
  const scope = scopeOf(input.briefText)
  const ac = acLines(input.briefText)
  const verify = input.task.verify
  const verifyDetail = input.task.verifyDetail
  const reportLine = (input.report ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !/^#/.test(line) && !/^status\s*:/i.test(line))
  const paths = input.paths ?? [
    ...(input.task.size?.paths ?? []),
    ...(input.task.complexity?.paths ?? []),
  ]
  const after =
    verify === "pass"
      ? `task_verify pass${verifyDetail ? ` (${verifyDetail.slice(0, 120)})` : ""}`
      : reportLine
        ? reportLine
        : "checks recorded in the worker report"
  const before = ac.length ? `AC unmet: ${ac[0]}` : "behaviour before this branch"
  const door = doorFor(input.task)
  const blast = blastFor(input.task, scope)
  const closes = input.closes && input.task.task.match(/^\d+$/) ? `\n\nCloses #${input.task.task}.` : ""
  const summaryBits = [
    goal ? `Goal: ${goal}` : undefined,
    `Task \`${input.task.task}\` on \`${input.task.branch ?? "branch"}\`.`,
    "",
    "```text",
    fileTree(paths),
    "```",
  ].filter((line) => line !== undefined)
  return [
    "## Summary",
    "",
    ...summaryBits,
    "",
    "## Evidence",
    "",
    `- **Before:** ${before}`,
    `  **After:** ${after}`,
    "",
    "## Merge Danger",
    "",
    `**Door:** ${door}`,
    "",
    `**Blast Radius:** ${blast}`,
    scope ? `\nScope note: ${scope}` : "",
    closes,
  ]
    .filter((line) => line !== undefined)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n"
}

export function assertSafePushArgs(args: readonly string[]) {
  for (const arg of args) {
    if (arg === "--force" || arg === "-f" || arg === "--force-with-lease" || arg.startsWith("+")) {
      throw new Error("task_pr never force-pushes. Refusing unsafe git push arguments.")
    }
  }
}

export type Forge = "github" | "azure" | "gitlab" | "bitbucket" | "other"

export function remoteHost(url: string) {
  const value = url.trim()
  if (!value) return ""
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return new URL(value).hostname.toLowerCase()
  } catch {
    return ""
  }
  const scp = /^(?:[^@\s]+@)?([^:/\s]+):/.exec(value)
  return scp?.[1]?.toLowerCase() ?? ""
}

export function forgeOf(url: string): Forge {
  const host = remoteHost(url)
  if (host === "github.com" || host === "www.github.com" || host.endsWith(".ghe.com")) return "github"
  if (host === "dev.azure.com" || host === "ssh.dev.azure.com" || host.endsWith(".visualstudio.com")) return "azure"
  if (host === "gitlab.com" || host.endsWith(".gitlab.com") || host.startsWith("gitlab.")) return "gitlab"
  if (host === "bitbucket.org" || host === "altssh.bitbucket.org") return "bitbucket"
  return "other"
}

function trimGitSuffix(value: string) {
  return value.replace(/\.git$/i, "").replace(/\/+$/, "")
}

function azureParts(url: string) {
  const value = url.trim()
  const https = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/i.exec(value)
  if (https) {
    const host = https[1].toLowerCase()
    const parts = trimGitSuffix(https[2]).split("/").filter(Boolean)
    const gitAt = parts.indexOf("_git")
    if (gitAt >= 1 && parts[gitAt + 1]) {
      const repo = parts[gitAt + 1]
      const project = parts[gitAt - 1]
      const org = host.endsWith(".visualstudio.com") ? host.slice(0, -".visualstudio.com".length) : parts[0]
      if (org && project && repo) return { host, org, project, repo }
    }
  }
  const ssh = /^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(value)
  if (ssh) return { host: "dev.azure.com", org: ssh[1], project: ssh[2], repo: ssh[3] }
  return undefined
}

function pathParts(url: string) {
  const value = url.trim()
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      const parsed = new URL(value)
      return { host: parsed.hostname.toLowerCase(), parts: trimGitSuffix(parsed.pathname).split("/").filter(Boolean) }
    }
  } catch {
    return undefined
  }
  const scp = /^(?:[^@\s]+@)?([^:/\s]+):(.+)$/.exec(value)
  if (!scp) return undefined
  return { host: scp[1].toLowerCase(), parts: trimGitSuffix(scp[2]).split("/").filter(Boolean) }
}

// A page where a person can open the request. Not a created pull request URL.
export function pullRequestCreateUrl(
  url: string,
  branch: string,
  base: string,
  options: { title?: string; draft?: boolean } = {},
) {
  const forge = forgeOf(url)
  if (forge === "azure") {
    const parts = azureParts(url)
    if (!parts) return ""
    const host = parts.host.endsWith(".visualstudio.com") ? parts.host : "dev.azure.com"
    const prefix = host === "dev.azure.com" ? `https://dev.azure.com/${parts.org}/${parts.project}` : `https://${host}/${parts.project}`
    return `${prefix}/_git/${parts.repo}/pullrequestcreate?sourceRef=${encodeURIComponent(branch)}&targetRef=${encodeURIComponent(base)}`
  }
  if (forge === "gitlab" || forge === "bitbucket") {
    const parsed = pathParts(url)
    if (!parsed || parsed.parts.length < 2) return ""
    const repo = parsed.parts.join("/")
    if (forge === "gitlab") {
      const title = options.title?.trim() ?? ""
      const marked = options.draft && title && !/^(?:\[draft\]|draft:|\(draft\))/i.test(title) ? `Draft: ${title}` : title
      const titleQuery = marked ? `&merge_request[title]=${encodeURIComponent(marked)}` : ""
      return `https://${parsed.host}/${repo}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(branch)}&merge_request[target_branch]=${encodeURIComponent(base)}${titleQuery}`
    }
    return `https://bitbucket.org/${repo}/pull-requests/new?source=${encodeURIComponent(branch)}&dest=${encodeURIComponent(base)}`
  }
  return ""
}

export type PrTool = "gh" | "az" | "glab"

export function toolOrder(forge: Forge): PrTool[] {
  switch (forge) {
    case "azure":
      return ["az", "gh", "glab"]
    case "gitlab":
      return ["glab", "gh", "az"]
    case "github":
    case "bitbucket":
    case "other":
      return ["gh", "az", "glab"]
    default: {
      const never: never = forge
      return never
    }
  }
}

function repositoryName(origin: string) {
  return azureParts(origin)?.repo ?? pathParts(origin)?.parts.at(-1) ?? ""
}

async function probeTool(
  tool: PrTool,
  origin: string,
  cwd: string,
  run: PrRunner,
  which: (command: string) => Promise<string | undefined>,
) {
  const bin = await which(tool)
  if (!bin) return undefined
  switch (tool) {
    case "gh": {
      const seen = await run(bin, ["repo", "view", "--json", "url"], cwd)
      return seen.code === 0 ? bin : undefined
    }
    case "az": {
      const repo = repositoryName(origin)
      if (!repo) return undefined
      const seen = await run(bin, ["repos", "show", "--repository", repo, "--detect", "true", "--output", "json"], cwd)
      return seen.code === 0 ? bin : undefined
    }
    case "glab": {
      const seen = await run(bin, ["repo", "view", "--output", "json"], cwd)
      return seen.code === 0 ? bin : undefined
    }
    default: {
      const never: never = tool
      return never
    }
  }
}

export async function detectPullRequestTool(
  origin: string,
  cwd: string,
  run: PrRunner,
  which: (command: string) => Promise<string | undefined>,
) {
  for (const tool of toolOrder(forgeOf(origin))) {
    const bin = await probeTool(tool, origin, cwd, run, which)
    if (bin) return { tool, bin }
  }
  return undefined
}

function createCommand(tool: PrTool, draft: boolean, branch: string, base: string, title: string) {
  switch (tool) {
    case "gh":
      return `gh pr create --draft=${draft ? "true" : "false"} --base ${base} --head ${branch} --title ${JSON.stringify(title)} --body-file <draft>`
    case "az":
      return `az repos pr create --detect true --source-branch ${branch} --target-branch ${base} --title ${JSON.stringify(title)} --draft ${draft ? "true" : "false"}`
    case "glab":
      return `glab mr create --source-branch ${branch} --target-branch ${base} --title ${JSON.stringify(title)} --description-file <draft> --yes --push=false${draft ? " --draft" : ""}`
    default: {
      const never: never = tool
      return never
    }
  }
}

function azurePrUrl(parsed: { pullRequestId?: number; repository?: { webUrl?: string } }, origin: string) {
  const id = parsed.pullRequestId
  const web = parsed.repository?.webUrl?.replace(/\/+$/, "")
  if (typeof id === "number" && web) return { url: `${web}/pullrequest/${id}`, number: id }
  const parts = azureParts(origin)
  if (typeof id === "number" && parts) {
    const host = parts.host.endsWith(".visualstudio.com") ? parts.host : "dev.azure.com"
    const prefix = host === "dev.azure.com" ? `https://dev.azure.com/${parts.org}/${parts.project}` : `https://${host}/${parts.project}`
    return { url: `${prefix}/_git/${parts.repo}/pullrequest/${id}`, number: id }
  }
  return { url: "", number: typeof id === "number" ? id : undefined }
}

function hostSessionId(value: string | undefined) {
  const id = value?.trim() ?? ""
  return id.startsWith("ses") ? id : ""
}

// OpenCode permission prompts need a Session.ID (starts with "ses"). Prefer the caller,
// then the task's bound child, then a ses-prefixed brief key or the last attached brief session.
export async function resolvePrSession(
  store: Store,
  task: Pick<TaskFile, "session" | "briefSession">,
  inputSession?: string,
  contextSession?: string,
) {
  const fromInput = hostSessionId(inputSession)
  if (fromInput) return fromInput
  const fromContext = hostSessionId(contextSession)
  if (fromContext) return fromContext
  const fromBound = hostSessionId(task.session)
  if (fromBound) return fromBound
  const fromBriefKey = hostSessionId(task.briefSession)
  if (fromBriefKey) return fromBriefKey
  if (!task.briefSession) return ""
  const brief = await findSessionBrief(store, task.briefSession)
  return [...(brief?.sessions ?? [])].reverse().map(hostSessionId).find(Boolean) ?? ""
}

export function refuseDefaultBranch(branch: string, extra: readonly string[] = []) {
  const name = branch.replace(/^refs\/heads\//, "").trim()
  const blocked = new Set([...DEFAULT_BRANCHES, ...extra.map((item) => item.trim()).filter(Boolean)])
  if (blocked.has(name)) {
    throw new Error(
      `Refusing to push default branch "${name}". task_pr only pushes the task feature branch.`,
    )
  }
}

type OpenedPr = {
  url: string
  number?: number
  draft: boolean
  existing: boolean
  note: string
}

async function openAzurePr(
  az: string,
  run: PrRunner,
  cwd: string,
  input: { branch: string; base: string; title: string; body: string; draft: boolean; origin: string },
): Promise<OpenedPr> {
  const listed = await run(
    az,
    ["repos", "pr", "list", "--detect", "true", "--source-branch", input.branch, "--status", "active", "--output", "json"],
    cwd,
  )
  if (listed.code === 0 && listed.stdout.trim()) {
    try {
      const rows = JSON.parse(listed.stdout) as Array<{ pullRequestId?: number; isDraft?: boolean; repository?: { webUrl?: string } }>
      const row = Array.isArray(rows) ? rows[0] : undefined
      if (row) {
        const found = azurePrUrl(row, input.origin)
        if (found.url) return { url: found.url, number: found.number, draft: Boolean(row.isDraft), existing: true, note: "" }
      }
    } catch {
      // Create when the list payload is not JSON.
    }
  }
  const created = await run(
    az,
    [
      "repos",
      "pr",
      "create",
      "--detect",
      "true",
      "--source-branch",
      input.branch,
      "--target-branch",
      input.base,
      "--title",
      input.title,
      "--description",
      input.body,
      "--draft",
      input.draft ? "true" : "false",
      "--output",
      "json",
    ],
    cwd,
  )
  if (created.code !== 0) {
    return { url: "", draft: input.draft, existing: false, note: `az repos pr create failed: ${created.stderr || created.stdout || `exit ${created.code}`}` }
  }
  try {
    const parsed = JSON.parse(created.stdout) as { pullRequestId?: number; isDraft?: boolean; repository?: { webUrl?: string } }
    const found = azurePrUrl(parsed, input.origin)
    return { url: found.url, number: found.number, draft: parsed.isDraft ?? input.draft, existing: false, note: found.url ? "" : "az repos pr create finished without a URL" }
  } catch {
    return { url: "", draft: input.draft, existing: false, note: "az repos pr create finished without JSON" }
  }
}

async function openGitlabMr(
  glab: string,
  run: PrRunner,
  cwd: string,
  input: { branch: string; base: string; title: string; draftPath: string; draft: boolean },
): Promise<OpenedPr> {
  const listed = await run(glab, ["mr", "list", "--source-branch", input.branch, "--output", "json"], cwd)
  if (listed.code === 0 && listed.stdout.trim()) {
    try {
      const rows = JSON.parse(listed.stdout) as Array<{ web_url?: string; iid?: number; draft?: boolean }>
      const row = Array.isArray(rows) ? rows[0] : undefined
      if (row?.web_url) {
        return { url: row.web_url, number: typeof row.iid === "number" ? row.iid : undefined, draft: Boolean(row.draft), existing: true, note: "" }
      }
    } catch {
      // Create when the list payload is not JSON.
    }
  }
  const created = await run(
    glab,
    [
      "mr",
      "create",
      "--source-branch",
      input.branch,
      "--target-branch",
      input.base,
      "--title",
      input.title,
      "--description-file",
      input.draftPath,
      "--yes",
      "--push=false",
      ...(input.draft ? ["--draft"] : []),
    ],
    cwd,
  )
  if (created.code !== 0) {
    return { url: "", draft: input.draft, existing: false, note: `glab mr create failed: ${created.stderr || created.stdout || `exit ${created.code}`}` }
  }
  const url = created.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) || ""
  const fromUrl = /\/merge_requests\/(\d+)\s*$/.exec(url)
  return {
    url,
    number: fromUrl ? Number(fromUrl[1]) : undefined,
    draft: input.draft,
    existing: false,
    note: url ? "" : "glab mr create finished without a URL",
  }
}

async function gatePr(task: TaskFile, force: boolean, reviewAxes: boolean) {
  if (task.prototypeOf && !task.prototypeImplements) {
    throw new Error(
      `${task.task} is a throwaway prototype for ${task.prototypeOf}. Do not open a pull request unless the chief records that the verdict is the implementation. Call task_prototype with implements true.`,
    )
  }
  const block = mandatoryBlock(task)
  if (block) throw new Error(block)
  if (task.reviewStale && !force) throw new Error(`${task.task}: stale review. Implementation changed or cannot be checked. Repeat the review before task_pr.`)
  if (task.findings === "pending" && !force) {
    throw new Error(
      `Findings for ${task.task} are still pending. Call task_findings first, or pass force to open a pull request anyway.`,
    )
  }
  if (reviewRequired(task) && !reviewComplete(task) && !force) {
    const send = reviewAxes ? `[review/standards] ${task.task} and [review/spec] ${task.task}` : `[review] ${task.task}`
    throw new Error(`${task.task} needs a finished review before task_pr. Send ${send}, then call task_pr.`)
  }
  if (!force && finishVerifyRequired(task) && task.verify !== "pass") {
    throw new Error(
      `${task.task} needs a passing task_verify before task_pr. Call task_verify ${task.task} first, or pass force.`,
    )
  }
  const implementReady = task.status === "done" || task.status === "in-review"
  const prStepOpen =
    isPrLabel(task.label) &&
    (task.status === "running" || task.status === "blocked" || task.status === "needs-decision")
  if (!implementReady && !prStepOpen && !force) {
    throw new Error(
      task.status === "needs-decision"
        ? `${task.task} is needs-decision. Replace the status line in the task report with status: done, call task_status, then call task_pr again. Ask the user before you pass force.`
        : `${task.task} is ${task.status}, not done. Finish implement (and review when required), then call task_pr. Ask the user before you pass force.`,
    )
  }
}

export async function runTaskPr(
  cfg: Pick<Config, "prPush" | "prDraft" | "prCloses" | "statusBase" | "reviewAxes" | "completionRequirements">,
  store: Store,
  input: PrInput,
  options: PrOptions = {},
  context?: PrContext,
): Promise<PrResult> {
  if (!isTaskId(input.task)) throw new Error(`"${input.task}" is not a task id.`)
  const git = options.git ?? defaultGit
  const run = options.run ?? defaultRun
  const which = options.which ?? defaultWhich
  const now = options.now ?? (() => new Date().toISOString())
  const force = Boolean(input.force)
  const dryRun = Boolean(input.dryRun)

  const task = await loadTask(store, input.task)
  if (!task) throw new Error(`No task record for ${input.task}. Call task_open first.`)
  await gatePr(task, force, Boolean(cfg.reviewAxes))
  const missing = !force && completionBlock(task, cfg.completionRequirements)
  if (missing) throw new Error(missing)

  const tree = await loadWorktree(store, input.task)
  if (!tree) throw new Error(`No worktree for ${input.task}. Call task_worktree first.`)
  if (!(await exists(tree.path))) throw new Error(`Worktree missing on disk: ${tree.path}`)

  const branch = await git(tree.path, "symbolic-ref", "--short", "-q", "HEAD").catch(() => tree.branch)
  if (branch !== tree.branch && !force) {
    throw new Error(
      `Worktree is on ${branch}, but the task recorded ${tree.branch}. Check out the task branch, or pass force.`,
    )
  }
  const base = (cfg.statusBase ?? "main").trim()
  refuseDefaultBranch(branch, base ? [base, base.replace(/^origin\//, "")] : [])
  const dirty = await git(tree.path, "status", "--porcelain").catch(() => "x")
  if (dirty) {
    throw new Error(
      `${tree.path} has uncommitted changes. Commit or discard them before task_pr.`,
    )
  }

  const facts = await factsFor(store, tree, undefined, cfg.statusBase)
  if (facts.ahead < 1 && !task.prUrl) {
    throw new Error(
      `${input.task} has no commits ahead of ${facts.base}. Commit the work before opening a PR.`,
    )
  }

  const resolved = await resolveTaskBrief(store, input.task, task.briefSession)
  const briefText = resolved?.text ?? (await readOptional(await legacyBriefPath(store, input.task)) ?? "")
  const report = await readOptional(await reportPath(store, input.task)) ?? ""
  const title = titleOf(task, briefText, input.title)
  const body =
    input.body?.trim() ||
    scaffoldPrBody({
      task: { ...task, branch },
      briefText,
      report,
      closes: cfg.prCloses === true,
    })
  const draft = input.ready === true ? false : cfg.prDraft === true
  const baseRef = (tree.base ?? task.base ?? cfg.statusBase ?? "main").replace(/^origin\//, "")
  const origin = await git(tree.path, "remote", "get-url", "origin").catch(() => "")
  const forge = forgeOf(origin)
  const detected = await detectPullRequestTool(origin, tree.path, run, which)
  const createUrl = detected ? "" : pullRequestCreateUrl(origin, branch, baseRef, { title, draft })
  const commands = [`git -C ${tree.path} push -u origin HEAD`]
  if (detected) commands.push(createCommand(detected.tool, draft, branch, baseRef, title))
  else if (createUrl) commands.push(createUrl)
  const notes: string[] = []
  if (detected) notes.push(`Pull request tool: ${detected.tool}`)

  if (task.prUrl && !dryRun) {
    notes.push(`Existing PR recorded: ${task.prUrl}`)
    return {
      task: input.task,
      mode: "existing",
      title,
      body,
      branch,
      base: baseRef,
      draft: task.prDraft ?? draft,
      prUrl: task.prUrl,
      prNumber: task.prNumber,
      commands,
      notes,
    }
  }

  if (dryRun) {
    const draftPath = await reportPath(store, input.task, "-pr")
    await mkdir(path.dirname(draftPath), { recursive: true })
    await writeFile(draftPath, `# ${title}\n\n${body}`)
    notes.push(`Wrote draft body to ${path.relative(store.home, draftPath).split(path.sep).join("/")}`)
    notes.push(detected ? `dryRun: no push and no ${detected.tool} create` : "dryRun: no push and no pull request tool recognised this remote")
    return {
      task: input.task,
      mode: "dry-run",
      title,
      body,
      branch,
      base: baseRef,
      draft,
      commands,
      notes,
    }
  }

  if (cfg.prPush === "deny") {
    throw new Error(
      'prPush is "deny". Set prPush to "ask" or "allow" to let task_pr push (global push stays denied for agents).',
    )
  }
  if (cfg.prPush === "ask") {
    if (!options.ask) {
      throw new Error(
        'prPush is "ask" but no approval hook is available. Approve in the host UI, or set prPush to "allow".',
      )
    }
    const sessionID = await resolvePrSession(store, task, input.session, context?.sessionID)
    await options.ask({
      command: commands[0],
      title,
      body,
      branch,
      base: baseRef,
      sessionID: sessionID || undefined,
      agent: context?.agent,
    })
  }

  const pushArgs = ["push", "-u", "origin", "HEAD"]
  assertSafePushArgs(pushArgs)
  // Lock only the push: upsertTask below takes the same task lock and it is not reentrant.
  const pushed = await withTaskLock(store, input.task, () => run("git", ["-C", tree.path, ...pushArgs], tree.path))
  if (pushed.code !== 0) {
    throw new Error(`git push failed: ${pushed.stderr || pushed.stdout || `exit ${pushed.code}`}`)
  }
  notes.push("Pushed branch to origin")
  await upsertTask(store, input.task, { branchPushed: true })

  if (!detected) {
    const draftPath = await reportPath(store, input.task, "-pr")
    await mkdir(path.dirname(draftPath), { recursive: true })
    await writeFile(draftPath, `# ${title}\n\n${body}\n`)
    notes.push(`origin is ${forge}; no pull request tool recognised this remote. task_pr pushed the branch and wrote the body.`)
    if (createUrl) notes.push(`Open it at ${createUrl}`)
    notes.push(`Draft body at ${path.relative(store.home, draftPath).split(path.sep).join("/")}`)
    return {
      task: input.task,
      mode: "body-only",
      title,
      body,
      branch,
      base: baseRef,
      draft,
      commands,
      notes,
    }
  }

  if (detected.tool === "az" || detected.tool === "glab") {
    const draftPath = await reportPath(store, input.task, "-pr")
    await mkdir(path.dirname(draftPath), { recursive: true })
    await writeFile(draftPath, body)
    const opened = detected.tool === "az"
      ? await openAzurePr(detected.bin, run, tree.path, { branch, base: baseRef, title, body, draft, origin })
      : await openGitlabMr(detected.bin, run, tree.path, { branch, base: baseRef, title, draftPath, draft })
    if (!opened.url) {
      notes.push(opened.note)
      notes.push(`Branch is pushed; draft body at ${path.relative(store.home, draftPath).split(path.sep).join("/")}`)
      return {
        task: input.task,
        mode: "body-only",
        title,
        body,
        branch,
        base: baseRef,
        draft,
        commands,
        notes,
      }
    }
    await upsertTask(store, input.task, {
      prUrl: opened.url,
      prNumber: opened.number,
      prDraft: opened.draft,
      prAt: now(),
      branchPushed: true,
    })
    notes.push(opened.existing ? `Attached existing PR ${opened.url}` : `Opened ${opened.draft ? "draft " : ""}PR ${opened.url}`)
    return {
      task: input.task,
      mode: opened.existing ? "existing" : "created",
      title,
      body,
      branch,
      base: baseRef,
      draft: opened.draft,
      prUrl: opened.url,
      prNumber: opened.number,
      commands,
      notes,
    }
  }

  const gh = detected.bin

  // Prefer attaching to an existing PR for this head.
  const existing = await run(gh, ["pr", "view", branch, "--json", "url,number,isDraft"], tree.path)
  if (existing.code === 0 && existing.stdout.trim()) {
    try {
      const parsed = JSON.parse(existing.stdout) as { url?: string; number?: number; isDraft?: boolean }
      if (parsed.url) {
        await upsertTask(store, input.task, {
          prUrl: parsed.url,
          prNumber: typeof parsed.number === "number" ? parsed.number : undefined,
          prDraft: Boolean(parsed.isDraft),
          prAt: now(),
          branchPushed: true,
        })
        notes.push(`Attached existing PR ${parsed.url}`)
        return {
          task: input.task,
          mode: "existing",
          title,
          body,
          branch,
          base: baseRef,
          draft: Boolean(parsed.isDraft),
          prUrl: parsed.url,
          prNumber: typeof parsed.number === "number" ? parsed.number : undefined,
          commands,
          notes,
        }
      }
    } catch {
      // Fall through to create when the view payload is not JSON.
    }
  }

  const createArgs = [
    "pr",
    "create",
    ...(draft ? ["--draft"] : []),
    "--base",
    baseRef,
    "--head",
    branch,
    "--title",
    title,
    "--body",
    body,
  ]
  const created = await run(gh, createArgs, tree.path)
  if (created.code !== 0) {
    notes.push(`gh pr create failed: ${created.stderr || created.stdout || `exit ${created.code}`}`)
    const draftPath = await reportPath(store, input.task, "-pr")
    await mkdir(path.dirname(draftPath), { recursive: true })
    await writeFile(draftPath, `# ${title}\n\n${body}\n`)
    notes.push(`Branch is pushed; draft body at ${path.relative(store.home, draftPath).split(path.sep).join("/")}`)
    return {
      task: input.task,
      mode: "body-only",
      title,
      body,
      branch,
      base: baseRef,
      draft,
      commands,
      notes,
    }
  }
  const prUrl = created.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) || ""
  let prNumber: number | undefined
  const fromUrl = /\/pull\/(\d+)\s*$/.exec(prUrl)
  if (fromUrl) prNumber = Number(fromUrl[1])
  await upsertTask(store, input.task, {
    prUrl: prUrl || undefined,
    prNumber,
    prDraft: draft,
    prAt: now(),
    branchPushed: true,
  })
  notes.push(prUrl ? `Opened ${draft ? "draft " : ""}PR ${prUrl}` : "gh pr create finished without a URL")
  return {
    task: input.task,
    mode: "created",
    title,
    body,
    branch,
    base: baseRef,
    draft,
    prUrl: prUrl || undefined,
    prNumber,
    commands,
    notes,
  }
}

export function formatPr(result: PrResult) {
  const lines = [
    `PR (${result.mode}): ${result.task}`,
    `Title: ${result.title}`,
    `Branch: ${result.branch} → ${result.base} (${result.draft ? "draft" : "ready"})`,
    result.prUrl ? `URL: ${result.prUrl}` : undefined,
    result.prNumber !== undefined ? `Number: ${result.prNumber}` : undefined,
    "",
    "Commands:",
    ...result.commands.map((command) => `- ${command}`),
    "",
    "Body:",
    result.body.trimEnd(),
    "",
    ...result.notes.map((note) => `Note: ${note}`),
    result.mode === "created" || result.mode === "existing"
      ? "The task stays open until the branch is merged. Then call task_close."
      : undefined,
  ]
  return lines.filter((line) => line !== undefined).join("\n")
}

export function prTool(
  cfg: Config,
  store: Store,
  options: PrOptions = {},
) {
  return {
    name: "task_pr",
    description: renderTemplate("tools/pr.md"),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/pr-task.md") },
        title: { type: "string", description: renderTemplate("tools/pr-title.md") },
        body: {
          type: "string",
          description: renderTemplate("tools/pr-body.md"),
        },
        dryRun: {
          type: "boolean",
          description: renderTemplate("tools/pr-dry-run.md"),
        },
        ready: {
          type: "boolean",
          description: renderTemplate("tools/pr-ready.md"),
        },
        force: {
          type: "boolean",
          description: renderTemplate("tools/pr-force.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/pr-session.md"),
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    async execute(
      raw: {
        task?: unknown
        title?: unknown
        body?: unknown
        dryRun?: unknown
        ready?: unknown
        force?: unknown
        session?: unknown
      },
      context?: PrContext,
    ) {
      const result = await runTaskPr(
        cfg,
        store,
        {
          task: String(raw.task ?? "").trim(),
          title: raw.title === undefined ? undefined : String(raw.title),
          body: raw.body === undefined ? undefined : String(raw.body),
          dryRun: Boolean(raw.dryRun),
          ready: Boolean(raw.ready),
          force: Boolean(raw.force),
          session: raw.session === undefined ? undefined : String(raw.session),
        },
        options,
        context,
      )
      return { content: formatPr(result) }
    },
  }
}
