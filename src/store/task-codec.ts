import { verdicts } from "./task-types.ts"

function verdict(value?: string) {
  return value ? verdicts.find(item => item === value) ?? "inconclusive" : undefined
}

import { spendOf, type TaskSpend } from "./cost.ts"
import { dimensions, displayStatus } from "../policy/task-lifecycle.ts"
import type { Rating, Size } from "../tools/sizing.ts"
import { isStatus, isStakes, isFindings, isModelMatch, isPrStatus, isInstallStatus, namedSeam, seamsEmpty,
  type NamedSeam, type Seams, type TaskFile, type TaskStatus } from "./task-domain.ts"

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

export function renderSeams(seams: Seams): string {
  return typeof seams === "string" ? seams : JSON.stringify(seams)
}

export function parseTask(task: string, text: string): TaskFile {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  const meta: Record<string, string> = {}
  if (match) {
    for (const line of match[1].split("\n")) {
      const i = line.indexOf(":")
      if (i > 0) {
        const key = line.slice(0, i).trim()
        if (!(key in meta)) meta[key] = line.slice(i + 1).trim()
      }
    }
  }
  const body = (match ? match[2] : text).trim()
  const title = meta.title || /^#\s+(.+)$/m.exec(body)?.[1]?.trim()
  const status: TaskStatus = meta.status && isStatus(meta.status) ? meta.status : "queued"
  const paused = status === "blocked" || status === "needs-decision"
  const execution = paused || status === "in-review" ? meta.execution : undefined
  const assurance = meta.assurance
  const state = dimensions({ status, review: meta.review === "finished" ? "finished" : undefined,
    execution: execution === "queued" || execution === "running" || execution === "done" ? execution : undefined,
    assurance: paused && assurance === "in-review" ? assurance :
      status !== "in-review" && (assurance === "idle" || assurance === "finished") ? assurance : undefined,
  })
  return {
    task,
    ...state,
    status: displayStatus(state),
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
    reviewRevision: meta.review_revision,
    standardsRevision: meta.standards_revision,
    specRevision: meta.spec_revision,
    reviewStale: meta.review_stale === "true" || undefined,
    reviewStandards: verdict(meta.review_standards),
    reviewStandardsSession: meta.review_standards_session,
    reviewSpecSession: meta.review_spec_session,
    reviewSpec: verdict(meta.review_spec),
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
    completionRuns: meta.completionRuns ? JSON.parse(meta.completionRuns) : undefined,
    reviewFindings: meta.reviewFindings ? JSON.parse(meta.reviewFindings) : undefined,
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

export function renderTask(file: TaskFile) {
  const state = dimensions(file)
  const status = displayStatus(state)
  // Keep legacy status edits effective; only persist what the projection hides.
  const inferred = dimensions({ status, review: file.review })
  const meta = [
    `status: ${status}`,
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
    ...(file.reviewRevision ? [`review_revision: ${file.reviewRevision}`] : []),
    ...(file.standardsRevision ? [`standards_revision: ${file.standardsRevision}`] : []),
    ...(file.specRevision ? [`spec_revision: ${file.specRevision}`] : []),
    ...(file.reviewStale ? [`review_stale: ${file.reviewStale}`] : []),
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
    ...(file.completionRuns ? [`completionRuns: ${JSON.stringify(file.completionRuns)}`] : []),
    ...(file.reviewFindings?.length ? [`reviewFindings: ${JSON.stringify(file.reviewFindings)}`] : []),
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
    ...(state.execution !== inferred.execution ? [`execution: ${state.execution}`] : []),
    ...(state.assurance !== inferred.assurance ? [`assurance: ${state.assurance}`] : []),
    `updated: ${file.updated}`,
  ].map((line) => line.replace(/[\r\n]+/g, " "))
  const lines = [
    "---",
    ...meta,
    "---",
    "",
    file.body.trimEnd(),
    "",
  ]
  return lines.join("\n")
}

export function taskSnapshot(file: TaskFile) {
  return parseTask(file.task, renderTask(file))
}
