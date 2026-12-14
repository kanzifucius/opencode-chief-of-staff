import { listTaskHistory, type TerminalState } from "./history.ts"
import { listOptional, readOptional } from "./optional.ts"
import { mkdir } from "node:fs/promises"
import { withFileLock, writeAtomic } from "./atomic.ts"
import path from "node:path"
import { spendOf, type TaskSpend } from "./cost.ts"
import type { ModelMatch } from "../config/model-cert.ts"
import { isInstallStatus, type InstallStatus } from "./install.ts"
import type { Rating, Size } from "../tools/sizing.ts"
import { reviewRequired } from "../policy/finish.ts"
import { reviewComplete } from "../policy/review.ts"
import { exists, git, type Store } from "./paths.ts"
import type { Worktree } from "./worktrees.ts"

export type TaskStatus = "queued" | "running" | "blocked" | "needs-decision" | "in-review" | "done"

export type PrStatus = "done" | "blocked" | "needs-decision"

// Consequence of a mistake, separate from size (reading load) and complexity (cause / design / span).
export type Stakes = "low" | "high"

// After a review finishes, findings stay pending until the chief confirms or clears them.
export type Findings = "pending" | "confirmed" | "not-reproduced" | "none"

export type TaskFile = {
  task: string
  status: TaskStatus
  repo?: string
  worktree?: string
  branch?: string
  // The ref and commit the worktree branched from. task_status compares against baseCommit.
  base?: string
  baseCommit?: string
  // Bound child OpenCode session id (runtime), when a worker/reviewer is attached.
  session?: string
  // Session brief file key (slug or first OpenCode id) whose sessions/<key>.md checklist is generated from this task.
  briefSession?: string
  // Per-task Done when / AC (authoritative). The session brief checklist renders these; do not edit them only on the brief.
  doneWhen?: string
  ac?: string
  // Task ids that must be done before this task is on the ready frontier. Not the worker-reported `blocked` status.
  blockedBy?: string[]
  // The label of the child session bound to this task, for example impl/low or review.
  label?: string
  // Set when a high task's review has finished in its worktree.
  review?: "finished"
  reviewStandards?: "finished"
  reviewStandardsSession?: string
  reviewSpecSession?: string
  reviewSpec?: "finished"
  size?: Size
  complexity?: Rating
  stakes?: Stakes
  // What the router last chose for this task: tier, model, dispatched agent, and any label or stakes correction.
  // Profile role stored by the route: scout, worker, reviewer, or prCreator. An old task file may still hold a tier name.
  tier?: string
  /** Requested model ref from the last route (`provider/id` or `provider/id#variant`). */
  model?: string
  /** Model the host reported for the last child run (session, message, or live capture). */
  modelActual?: string
  /** Underlying model id after alias resolution (`Model.Info.modelID`). */
  modelResolved?: string
  /** Whether requested and actual match after alias normalisation. */
  modelMatch?: ModelMatch
  agent?: string
  corrected?: string
  /** Profile name used for the last profile-routed implement, escalate or review. */
  routeProfile?: string
  /** True after a failed verify has already moved the next implement or escalate to the next profile. */
  profileAdvanced?: boolean
  // Finding check after review: pending until confirmed, not-reproduced, or none (approve / no repair).
  findings?: Findings
  // Mechanical Done when: run via task_verify.
  verify?: "pass" | "fail"
  verifyDetail?: string
  // bug marks a defect. Omitted kind is a feature task and keeps today's implement path.
  kind?: "bug"
  // One Done when command that already failed. Set by task_verify on a bug fail, or by task_bug_loop.
  bugLoop?: string
  // Test seams beside Done when. A string is stored as written. A list is named boundaries.
  seams?: Seams
  // Prototype verdict that settled an open design choice. One line, stored as written.
  prototype?: string
  // The question that verdict settled.
  prototypeQuestion?: string
  // Product task this throwaway prototype serves. task_pr refuses this branch unless prototypeImplements.
  prototypeOf?: string
  // Chief said this prototype verdict is the implementation, so task_pr may open a PR.
  prototypeImplements?: boolean
  // Cumulative child-session spend from the host (tokens + USD). Updated on idle / after a run finishes.
  spend?: TaskSpend
  // Dependency install after task_worktree when installDeps is on: pass, fail, or skipped (no command).
  install?: InstallStatus
  // The command that was run (or would have been), for the task record and refusal messages.
  installCommand?: string
  // Truncated install output or failure detail.
  installDetail?: string
  // Current implement phase from a brief ## Phases list (index and name), when scoped.
  phase?: string
  // Open pull request recorded by task_pr (metadata only; status stays done when work is finished).
  prUrl?: string
  prNumber?: number
  prDraft?: boolean
  prAt?: string
  // True when the branch was pushed but gh create failed or was skipped.
  branchPushed?: boolean
  prStatus?: PrStatus
  title?: string
  updated: string
  body: string
}

const STATUSES: readonly TaskStatus[] = ["queued", "running", "blocked", "needs-decision", "in-review", "done"]
const STAKES: readonly Stakes[] = ["low", "high"]
const FINDINGS: readonly Findings[] = ["pending", "confirmed", "not-reproduced", "none"]
const MODEL_MATCHES: readonly ModelMatch[] = ["match", "mismatch", "unknown"]
const PR_STATUSES: readonly PrStatus[] = ["done", "blocked", "needs-decision"]
const isStatus = (value: string): value is TaskStatus => (STATUSES as readonly string[]).includes(value)
const isPrStatus = (value: string): value is PrStatus => (PR_STATUSES as readonly string[]).includes(value)
export const isStakes = (value: string): value is Stakes => (STAKES as readonly string[]).includes(value)
export const isFindings = (value: string): value is Findings => (FINDINGS as readonly string[]).includes(value)
const isModelMatch = (value: string): value is ModelMatch => (MODEL_MATCHES as readonly string[]).includes(value)

export type NamedSeam = { name: string; catches: string; misses: string }
export type Seams = string | NamedSeam[]

export function seamsEmpty(seams: Seams | undefined): boolean {
  if (seams === undefined) return true
  if (typeof seams === "string") return seams.trim() === ""
  return seams.length === 0
}

export function formatSeams(seams: Seams | undefined): string | undefined {
  if (seamsEmpty(seams) || seams === undefined) return undefined
  if (typeof seams === "string") return seams.trim()
  return seams
    .map((seam) => {
      const bits = [seam.name]
      if (seam.catches) bits.push(`catches: ${seam.catches}`)
      if (seam.misses) bits.push(`misses: ${seam.misses}`)
      return bits.join("; ")
    })
    .join(" | ")
}

function namedSeam(raw: unknown): NamedSeam | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const item = raw as { name?: unknown; catches?: unknown; misses?: unknown }
  const name = String(item.name ?? "").trim()
  if (!name) return undefined
  return {
    name,
    catches: String(item.catches ?? "").trim(),
    misses: String(item.misses ?? "").trim(),
  }
}

export function parseStoredSeams(raw: string | undefined): Seams | undefined {
  const text = raw?.trim()
  if (!text) return undefined
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text) as unknown
      if (!Array.isArray(parsed)) return text
      const seams = parsed.map(namedSeam).filter((seam): seam is NamedSeam => seam !== undefined)
      return seams.length ? seams : undefined
    } catch {
      return text
    }
  }
  return text
}

export function parseSeamsInput(raw: unknown): Seams | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === "string") {
    const text = raw.trim()
    if (!text) return undefined
    if (/\r|\n/.test(text)) throw new Error("seams must be one line, or a list of { name, catches, misses }.")
    return text
  }
  if (!Array.isArray(raw)) {
    throw new Error("seams must be a short string, or a list of { name, catches, misses }.")
  }
  const seams = raw.map((item, index) => {
    const seam = namedSeam(item)
    if (!seam) throw new Error(`seams[${index}] needs a name.`)
    return seam
  })
  return seams.length ? seams : undefined
}

export function renderSeams(seams: Seams): string {
  return typeof seams === "string" ? seams : JSON.stringify(seams)
}

function parse(task: string, text: string): TaskFile {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  const meta: Record<string, string> = {}
  if (match) {
    for (const line of match[1].split("\n")) {
      const i = line.indexOf(":")
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
    }
  }
  const body = (match ? match[2] : text).trim()
  const title = meta.title || /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  const status: TaskStatus = meta.status && isStatus(meta.status) ? meta.status : "queued"
  return {
    task,
    status,
    repo: meta.repo || undefined,
    worktree: meta.worktree || undefined,
    branch: meta.branch || undefined,
    base: meta.base || undefined,
    baseCommit: meta.base_commit || undefined,
    session: meta.session || undefined,
    briefSession: meta.brief_session || undefined,
    doneWhen: meta.done_when || undefined,
    ac: meta.ac || undefined,
    blockedBy: parseBlockedBy(meta.blocked_by),
    label: meta.label || undefined,
    review: meta.review === "finished" ? "finished" : undefined,
    reviewStandards: meta.review_standards === "finished" ? "finished" : undefined,
    reviewStandardsSession: meta.review_standards_session,
    reviewSpecSession: meta.review_spec_session,
    reviewSpec: meta.review_spec === "finished" ? "finished" : undefined,
    size: readJson<Size>(meta.size),
    complexity: readJson<Rating>(meta.complexity),
    stakes: meta.stakes && isStakes(meta.stakes) ? meta.stakes : undefined,
    tier: meta.tier || undefined,
    model: meta.model || undefined,
    modelActual: meta.model_actual || undefined,
    modelResolved: meta.model_resolved || undefined,
    modelMatch: meta.model_match && isModelMatch(meta.model_match) ? meta.model_match : undefined,
    agent: meta.agent || undefined,
    corrected: meta.corrected || undefined,
    routeProfile: meta.route_profile || undefined,
    profileAdvanced: meta.profile_advanced === "true" ? true : undefined,
    findings: meta.findings && isFindings(meta.findings) ? meta.findings : undefined,
    verify: meta.verify === "pass" || meta.verify === "fail" ? meta.verify : undefined,
    verifyDetail: meta.verify_detail || undefined,
    kind: meta.kind === "bug" ? "bug" : undefined,
    bugLoop: meta.bug_loop || undefined,
    seams: parseStoredSeams(meta.seams),
    prototype: meta.prototype || undefined,
    prototypeQuestion: meta.prototype_question || undefined,
    prototypeOf: meta.prototype_of || undefined,
    prototypeImplements: meta.prototype_implements === "true" ? true : undefined,
    spend: readSpend(meta),
    install: meta.install && isInstallStatus(meta.install) ? meta.install : undefined,
    installCommand: meta.install_command || undefined,
    installDetail: meta.install_detail || undefined,
    phase: meta.phase || undefined,
    prUrl: meta.pr_url || undefined,
    prNumber: meta.pr_number && /^\d+$/.test(meta.pr_number) ? Number(meta.pr_number) : undefined,
    prDraft: meta.pr_draft === "true" ? true : meta.pr_draft === "false" ? false : undefined,
    prAt: meta.pr_at || undefined,
    branchPushed: meta.branch_pushed === "true" ? true : undefined,
    prStatus: meta.pr_status && isPrStatus(meta.pr_status) ? meta.pr_status : undefined,
    title,
    updated: meta.updated || new Date().toISOString(),
    body: body || `# ${task}\n`,
  }
}

// Prefer the combined `spend` JSON; flat cost/tokens lines still load when present.
function readSpend(meta: Record<string, string>): TaskSpend | undefined {
  const fromJson = readJson<TaskSpend>(meta.spend)
  if (fromJson) return spendOf(fromJson)
  if (!meta.cost && !meta.tokens) return undefined
  return spendOf({
    cost: meta.cost ? Number(meta.cost) : 0,
    tokens: readJson(meta.tokens),
    sessions: {},
  })
}

function readJson<T>(value: string | undefined): T | undefined {
  if (!value) return undefined
  try {
    return JSON.parse(value) as T
  } catch {
    return undefined
  }
}

/** Front-matter `blocked_by` is a JSON array of task ids. A bad value is treated as absent. */
export function parseBlockedBy(raw: string | undefined): string[] | undefined {
  const value = readJson<unknown>(raw)
  if (!Array.isArray(value)) return undefined
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== "string") continue
    const id = item.trim()
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids.length ? ids : undefined
}

type Dependency = Pick<TaskFile, "task" | "briefSession" | "title"> & {
  state: TerminalState | "pending"
}

export const missingAdvice = "A legacy close may have no history. Verify the outcome before correcting the edge or restoring the record."

// Edges belong to a brief. Active IDs shadow earlier generations on that brief;
// history is newest first. Never infer completion from absence.
export async function dependencyIndex(store: Store, files: readonly TaskFile[]) {
  const entries = new Map<string, Dependency>()
  const key = (id: string, brief = "") => `${brief}\0${id}`
  for (const file of files) {
    entries.set(key(file.task, file.briefSession), { ...file, state: file.status === "done" ? "completed" : "pending" })
  }
  for (const record of await listTaskHistory(store)) {
    const k = key(record.task, record.briefSession)
    if (!entries.has(k)) entries.set(k, { ...record, state: record.terminal })
  }
  function get(id: string, brief?: string) {
    return entries.get(key(id, brief))
  }
  function describe(file?: TaskFile) {
    return (file?.blockedBy ?? []).map(id => ({ id, state: get(id, file?.briefSession)?.state ?? "missing" }))
  }
  function ready(file?: TaskFile) {
    return describe(file).every(edge => edge.state === "completed")
  }
  return { get, describe, ready, entries: entries.values(),
    readyIds: () => files.filter(file => file.status !== "done" && ready(file)).map(file => file.task) }
}

/** True when `task` blocked by `blockedBy` can reach itself through existing edges. */
export function blockedByCycle(task: string, blockedBy: readonly string[], files: readonly TaskFile[]) {
  const graph = new Map<string, readonly string[]>()
  for (const file of files) graph.set(file.task, file.blockedBy ?? [])
  graph.set(task, blockedBy)
  const seen = new Set<string>()
  const stack = new Set<string>()
  const visit = (id: string): boolean => {
    if (stack.has(id)) return true
    if (seen.has(id)) return false
    seen.add(id)
    stack.add(id)
    for (const next of graph.get(id) ?? []) {
      if (visit(next)) return true
    }
    stack.delete(id)
    return false
  }
  return visit(task)
}

/** Refusal text when `task` still has an open blocker. Undefined when the task is ready or missing. */
export async function frontierRefusal(store: Store, task: string) {
  const files = await listTasks(store)
  const file = files.find((item) => item.task === task)
  if (!file) return undefined
  const byId = new Map(files.map((item) => [item.task, item]))
  const deps = await dependencyIndex(store, files)
  const open = deps.describe(file).filter(edge => edge.state !== "completed")
  if (!open.length) return undefined
  const ready = deps.readyIds().filter((id) => {
    const other = byId.get(id)
    if (!file.briefSession) return !other?.briefSession
    return other?.briefSession === file.briefSession
  })
  const readyText = ready.length ? ready.join(", ") : "none"
  const reasons = open.map(({ id, state }) => state === "pending" ? id : `${id} (${state})`)
  const advice = open.some(edge => edge.state === "missing") ? ` ${missingAdvice}` : ""
  return `${task} is waiting on ${reasons.join(", ")}. Ready: ${readyText}. Start only a ready task.${advice}`
}

function render(file: TaskFile) {
  const lines = [
    "---",
    `status: ${file.status}`,
    ...(file.repo ? [`repo: ${file.repo}`] : []),
    ...(file.worktree ? [`worktree: ${file.worktree}`] : []),
    ...(file.branch ? [`branch: ${file.branch}`] : []),
    ...(file.base ? [`base: ${file.base}`] : []),
    ...(file.baseCommit ? [`base_commit: ${file.baseCommit}`] : []),
    ...(file.session ? [`session: ${file.session}`] : []),
    ...(file.briefSession ? [`brief_session: ${file.briefSession}`] : []),
    ...(file.doneWhen ? [`done_when: ${file.doneWhen}`] : []),
    ...(file.ac ? [`ac: ${file.ac}`] : []),
    ...(file.blockedBy?.length ? [`blocked_by: ${JSON.stringify(file.blockedBy)}`] : []),
    ...(file.label ? [`label: ${file.label}`] : []),
    ...(file.review ? [`review: ${file.review}`] : []),
    ...(file.reviewStandards ? [`review_standards: ${file.reviewStandards}`] : []),
    ...(file.reviewStandardsSession ? [`review_standards_session: ${file.reviewStandardsSession}`] : []),
    ...(file.reviewSpecSession ? [`review_spec_session: ${file.reviewSpecSession}`] : []),
    ...(file.reviewSpec ? [`review_spec: ${file.reviewSpec}`] : []),
    ...(file.size ? [`size: ${JSON.stringify(file.size)}`] : []),
    ...(file.complexity ? [`complexity: ${JSON.stringify(file.complexity)}`] : []),
    ...(file.stakes ? [`stakes: ${file.stakes}`] : []),
    ...(file.tier ? [`tier: ${file.tier}`] : []),
    ...(file.model ? [`model: ${file.model}`] : []),
    ...(file.modelActual ? [`model_actual: ${file.modelActual}`] : []),
    ...(file.modelResolved ? [`model_resolved: ${file.modelResolved}`] : []),
    ...(file.modelMatch ? [`model_match: ${file.modelMatch}`] : []),
    ...(file.agent ? [`agent: ${file.agent}`] : []),
    ...(file.corrected ? [`corrected: ${file.corrected}`] : []),
    ...(file.routeProfile ? [`route_profile: ${file.routeProfile}`] : []),
    ...(file.profileAdvanced ? [`profile_advanced: true`] : []),
    ...(file.findings ? [`findings: ${file.findings}`] : []),
    ...(file.verify ? [`verify: ${file.verify}`] : []),
    ...(file.verifyDetail ? [`verify_detail: ${file.verifyDetail}`] : []),
    ...(file.kind === "bug" ? [`kind: bug`] : []),
    ...(file.bugLoop ? [`bug_loop: ${file.bugLoop}`] : []),
    ...(file.seams && !seamsEmpty(file.seams) ? [`seams: ${renderSeams(file.seams)}`] : []),
    ...(file.prototype ? [`prototype: ${file.prototype}`] : []),
    ...(file.prototypeQuestion ? [`prototype_question: ${file.prototypeQuestion}`] : []),
    ...(file.prototypeOf ? [`prototype_of: ${file.prototypeOf}`] : []),
    ...(file.prototypeImplements ? [`prototype_implements: true`] : []),
    ...(file.spend ? [`spend: ${JSON.stringify(file.spend)}`] : []),
    ...(file.spend ? [`cost: ${file.spend.cost}`] : []),
    ...(file.spend ? [`tokens: ${JSON.stringify(file.spend.tokens)}`] : []),
    ...(file.install ? [`install: ${file.install}`] : []),
    ...(file.installCommand ? [`install_command: ${file.installCommand}`] : []),
    ...(file.installDetail ? [`install_detail: ${file.installDetail}`] : []),
    ...(file.phase ? [`phase: ${file.phase}`] : []),
    ...(file.prUrl ? [`pr_url: ${file.prUrl}`] : []),
    ...(file.prNumber !== undefined ? [`pr_number: ${file.prNumber}`] : []),
    ...(file.prDraft !== undefined ? [`pr_draft: ${file.prDraft}`] : []),
    ...(file.prAt ? [`pr_at: ${file.prAt}`] : []),
    ...(file.branchPushed ? [`branch_pushed: true`] : []),
    ...(file.prStatus ? [`pr_status: ${file.prStatus}`] : []),
    ...(file.title ? [`title: ${file.title}`] : []),
    `updated: ${file.updated}`,
    "---",
    "",
    file.body.trimEnd(),
    "",
  ]
  return lines.join("\n")
}

export async function loadTask(store: Store, task: string) {
  const text = await readOptional(store.file("tasks", `${task}.md`))
  return text === undefined ? undefined : parse(task, text)
}

export async function taskForSession(store: Store, sessionID: string) {
  const files = await listTasks(store)
  return files.find((file) => file.session === sessionID)
}

export async function listTasks(store: Store) {
  const names = await listOptional(store.file("tasks"))
  const files = await Promise.all(
    names.filter((n) => n.endsWith(".md")).map((n) => loadTask(store, n.slice(0, -3))),
  )
  return files.filter((f): f is TaskFile => f !== undefined).sort((a, b) => a.task.localeCompare(b.task))
}

export type TaskWriteOptions = {
  /** Skip regenerating the bound session brief checklist (used by checklist sync itself). */
  skipChecklistSync?: boolean
}

export type TaskWriteHook = (
  store: Store,
  file: TaskFile,
  before: TaskFile | undefined,
  options: TaskWriteOptions,
) => Promise<void>

const writeHooks: TaskWriteHook[] = []

/** Register a post-write hook (e.g. regenerate the session brief checklist). */
export function onTaskWrite(hook: TaskWriteHook) {
  writeHooks.push(hook)
}

export async function withTaskLock<T>(store: Store, task: string, write: () => Promise<T>) {
  await mkdir(store.file("tasks"), { recursive: true })
  const lock = store.file("tasks", `${task}.md.lock`)
  return withFileLock(lock, "task", write)
}

export async function saveTask(store: Store, file: TaskFile) {
  return withTaskLock(store, file.task, () => persistTask(store, file))
}

async function persistTask(store: Store, file: TaskFile) {
  const next = { ...file, updated: new Date().toISOString() }
  await writeAtomic(store.file("tasks", `${file.task}.md`), render(next))
  return next
}

function checklistFieldsChanged(before: TaskFile | undefined, next: TaskFile) {
  if (!next.briefSession) return false
  if (!before) return true
  return (
    before.title !== next.title ||
    before.status !== next.status ||
    before.doneWhen !== next.doneWhen ||
    before.ac !== next.ac ||
    (before.blockedBy ?? []).join("\0") !== (next.blockedBy ?? []).join("\0") ||
    formatSeams(before.seams) !== formatSeams(next.seams) ||
    before.briefSession !== next.briefSession
  )
}

type TaskPatch = Partial<Omit<TaskFile, "task" | "updated">>

// Derive dependent fields under the lock. Hooks can write this same task again.
export async function upsertTask(
  store: Store,
  task: string,
  change: TaskPatch | ((current: TaskFile | undefined) => TaskPatch | Promise<TaskPatch>),
  options: TaskWriteOptions = {},
) {
  const { existing, next } = await withTaskLock(store, task, async () => {
    const existing = await loadTask(store, task)
    const patch = typeof change === "function" ? await change(existing) : change
    const before = existing ?? {
      task, status: "queued" as TaskStatus, updated: new Date().toISOString(), body: `# ${task}\n`,
    }
    const title = patch.title ?? before.title
    let body = patch.body ?? before.body
    if (title && !/^#\s+/m.test(body)) body = `# ${title}\n\n${body}`
    else if (title) body = body.replace(/^#\s+.+$/m, `# ${title}`)
    const next = await persistTask(store, {
      ...before,
      ...patch,
      task,
      title,
      body,
      status: patch.status ?? before.status,
    })
    return { existing, next }
  })
  if (!options.skipChecklistSync && checklistFieldsChanged(existing, next)) {
    for (const hook of writeHooks) await hook(store, next, existing, options)
  }
  return next
}

export async function titleFromBrief(store: Store, task: string) {
  const brief = await readOptional(store.file("briefs", `${task}.md`)) ?? ""
  return /^#\s+(.+)$/m.exec(brief)?.[1]?.trim()
}

// Reads git facts for one recorded worktree. Used by task_status and by the task-file writer.
export type GitFacts = {
  task: string
  repo: string
  worktree: string
  branch: string
  exists: boolean
  dirty: boolean
  ahead: number
  behind: number
  base: string
  lastCommitAgeHours: number | undefined
  head: string | undefined
}

// `override` is an explicit task_status base. Otherwise compare with the commit the task started from.
export async function factsFor(store: Store, record: Worktree, override?: string, fallback = "main"): Promise<GitFacts> {
  const stored = !override && (record.baseCommit || record.base)
  const chosen = override || record.baseCommit || record.base || fallback
  const present = await exists(path.join(record.path, ".git"))
  if (!present) {
    return {
      task: record.task, repo: record.repo, worktree: record.path, branch: record.branch,
      exists: false, dirty: false, ahead: 0, behind: 0, base: chosen, lastCommitAgeHours: undefined, head: undefined,
    }
  }
  const dirty = Boolean(await git(record.path, "status", "--porcelain").catch(() => "x"))
  const head = await git(record.path, "rev-parse", "--short", "HEAD").catch(() => undefined)
  const branch = await git(record.path, "symbolic-ref", "--short", "-q", "HEAD").catch(() => record.branch)
  let ahead = 0
  let behind = 0
  // A stored commit is used as itself. A branch name such as main is the local branch, which may be stale.
  const baseRef = stored
    ? chosen
    : await git(record.clone, "rev-parse", "--verify", `refs/heads/${chosen}`).then(() => chosen, () => chosen)
  const counts = await git(record.path, "rev-list", "--left-right", "--count", `${baseRef}...HEAD`).catch(() => "0\t0")
  const [behindText, aheadText] = counts.split(/\s+/)
  behind = Number(behindText) || 0
  ahead = Number(aheadText) || 0
  const stamp = await git(record.path, "log", "-1", "--format=%ct").catch(() => "")
  const lastCommitAgeHours = stamp ? Math.max(0, Math.round((Date.now() / 1000 - Number(stamp)) / 3600)) : undefined
  return {
    task: record.task, repo: record.repo, worktree: record.path, branch,
    exists: true, dirty, ahead, behind, base: baseRef, lastCommitAgeHours, head,
  }
}

// A task stays in review until the task record says the review finished.
function openReview(current: TaskFile | undefined, _requireReview = false) {
  return reviewRequired(current) && !reviewComplete(current)
}

export function isPrLabel(label: string | undefined) {
  return label === "pr"
}

export function reportClaim(text: string) {
  let claimed: string | undefined
  let fence: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined
      continue
    }
    if (marker) {
      fence = marker[1]
      continue
    }
    const match = /^ {0,3}status\s*:\s*(done|blocked|needs-decision)\s*$/i.exec(line)
    if (match) claimed = match[1]?.toLowerCase()
  }
  return claimed
}

// Status when a child finishes. `reviewNow` is a review that just finished in the task's worktree.
export function statusAfterRun(
  current: TaskFile | undefined,
  claimed: string | undefined,
  label: string,
  reviewNow: boolean,
  requireReview = false,
): TaskStatus {
  if (isPrLabel(label)) return current?.status ?? "queued"
  const reviewed = reviewNow || reviewComplete(current)
  const high = reviewRequired(current)
  if (claimed === "blocked") return "blocked"
  if (claimed === "needs-decision" && !reviewed) return "needs-decision"
  if (claimed === "done") return high && !reviewed ? "in-review" : "done"
  if (label === "review" || label.startsWith("review/") || current?.status === "in-review") return "in-review"
  return "running"
}

// Maps git facts and the optional report into a status. The report's last status line wins when present.
export async function statusFrom(
  store: Store,
  facts: GitFacts,
  current?: TaskFile,
  requireReview = false,
): Promise<TaskStatus> {
  if (!facts.exists) return "queued"
  const report = await readOptional(store.file("reports", `${facts.task}.md`)) ?? ""
  const claimed = reportClaim(report)
  if (isPrLabel(current?.label) && (current?.status === "done" || current?.status === "in-review")) return current.status
  if (claimed === "blocked") return "blocked"
  if (claimed === "needs-decision" && !reviewComplete(current)) return "needs-decision"
  // A task is not done until its review has finished. That fact is on the task, not in a log.
  if (claimed === "done" && !facts.dirty) return openReview(current, requireReview) ? "in-review" : "done"
  if (current?.status === "in-review") return "in-review"
  if (!facts.dirty && facts.ahead === 0 && claimed === "done") return openReview(current, requireReview) ? "in-review" : "done"
  if (facts.dirty || facts.ahead > 0 || current?.status === "running") return "running"
  return current?.status === "done" ? "done" : "queued"
}

export function statusLine(
  facts: GitFacts,
  status: TaskStatus,
  title?: string,
  agent?: string,
  model?: { display?: string; match?: ModelMatch },
) {
  const age = facts.lastCommitAgeHours === undefined ? "no commits" : `${facts.lastCommitAgeHours}h ago`
  const tree = facts.exists ? facts.worktree : "(missing)"
  const label = title?.trim() && title.trim() !== facts.task ? title.trim() : "-"
  const who = agent?.trim() || "-"
  const modelText = model?.display?.trim() || "-"
  const matchText = model?.match || "-"
  return `${facts.task}\t${label}\t${status}\t${who}\t${modelText}\t${matchText}\t${facts.repo}\t${facts.branch}\t${facts.dirty ? "dirty" : "clean"}\tahead=${facts.ahead}\tbehind=${facts.behind}\t${age}\t${tree}`
}

/** Prefer resolved/actual for display; fall back to the requested route model. */
export function displayModel(file: Pick<TaskFile, "model" | "modelActual" | "modelResolved" | "modelMatch"> | undefined) {
  if (!file) return undefined
  return file.modelResolved || file.modelActual || file.model
}
