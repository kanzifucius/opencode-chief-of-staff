import { dimensions, displayStatus } from "../policy/task-lifecycle.ts"
import { seamsEmpty, type Seams, type TaskFile } from "./task-domain.ts"

// Markdown task files are a human-readable view of the row in chief.sqlite. Nothing here is parsed back
// for state. Only the part after the front matter is kept between renders, because people write there.

export function renderSeams(seams: Seams): string {
  return typeof seams === "string" ? seams : JSON.stringify(seams)
}

/** The human part of an existing view: everything after the front matter. */
export function viewBody(text: string | undefined) {
  if (text === undefined) return undefined
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  const body = (match ? match[1] : text).trim()
  return body || undefined
}

export function renderTask(file: TaskFile, existingBody?: string) {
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
    ...(file.sessionKey ? [`session_key: ${file.sessionKey}`] : []),
    ...(file.doneWhen ? [`done_when: ${file.doneWhen}`] : []),
    ...(file.ac ? [`ac: ${file.ac}`] : []),
    ...(file.blockedBy?.length ? [`blocked_by: ${JSON.stringify(file.blockedBy)}`] : []),
    ...(file.label ? [`label: ${file.label}`] : []),
    ...(file.review ? [`review: ${file.review}`] : []),
    ...(file.reviewRevision ? [`review_revision: ${file.reviewRevision}`] : []),
    ...(file.standardsRevision ? [`standards_revision: ${file.standardsRevision}`] : []),
    ...(file.specRevision ? [`spec_revision: ${file.specRevision}`] : []),
    ...(file.reviewStale ? [`review_stale: ${file.reviewStale}`] : []),
    ...(file.reviewSkipped ? [`review_skipped: ${file.reviewSkipped}`] : []),
    ...(file.reviewSkipped && file.reviewSkippedAt ? [`review_skipped_at: ${file.reviewSkippedAt}`] : []),
    ...(file.reviewStandards ? [`review_standards: ${file.reviewStandards}`] : []),
    ...(file.reviewStandardsSession ? [`review_standards_session: ${file.reviewStandardsSession}`] : []),
    ...(file.reviewSpecSession ? [`review_spec_session: ${file.reviewSpecSession}`] : []),
    ...(file.reviewSpec ? [`review_spec: ${file.reviewSpec}`] : []),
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
    ...(file.seams && !seamsEmpty(file.seams) ? [`seams: ${renderSeams(file.seams)}`] : []),
    ...(file.spend ? [`spend: ${JSON.stringify(file.spend)}`] : []),
    ...(file.spend ? [`cost: ${file.spend.cost}`] : []),
    ...(file.spend ? [`tokens: ${JSON.stringify(file.spend.tokens)}`] : []),
    ...(file.install ? [`install: ${file.install}`] : []),
    ...(file.installCommand ? [`install_command: ${file.installCommand}`] : []),
    ...(file.installDetail ? [`install_detail: ${file.installDetail}`] : []),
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
  const heading = `# ${(file.title ?? file.task).replace(/[\r\n]+/g, " ")}`
  const body = existingBody
    ? /^#\s+.+$/m.test(existingBody) ? existingBody.replace(/^#\s+.+$/m, () => heading) : `${heading}\n\n${existingBody}`
    : heading
  const lines = [
    "---",
    ...meta,
    "---",
    "",
    body.trimEnd(),
    "",
  ]
  return lines.join("\n")
}

