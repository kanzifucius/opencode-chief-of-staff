import { checksFromReport, completionBlock, mergeChecks, parseCriteria, recordCompletion } from "../policy/completion.ts"
import { mandatoryBlock } from "../policy/finish.ts"
import { implementationRevision } from "../store/revision.ts"
import { readOptional } from "../store/optional.ts"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import { decideContinuation, exhaustReport } from "../policy/continuation.ts"
import { observeRun, type RunResult } from "../store/runs.ts"
import { formatSpend, sessionSpendFrom, upsertSessionSpend } from "../store/cost.ts"
import {
  certifyModel,
  listedModelIndex,
  type ListedModel,
} from "../config/model-cert.ts"
import { reviewComplete, reviewSettled } from "../policy/finish.ts"
import { collectFindings, axisVerdict, reviewAxisOf } from "../policy/review.ts"
import type { Job } from "../routing/router.ts"
import { type Store } from "../store/paths.ts"
import { readIndex, reportPath } from "../store/layout.ts"
import { isPrLabel, loadTask, reportClaim, statusAfterRun, upsertTask, type PrStatus } from "../store/tasks.ts"
import type { ContinuationDecision, IdleBackground } from "../policy/continuation.ts"

type Completion = {
  cfg: Pick<Config, "reviewAxes" | "strictActual" | "continuation" | "continuationRetries" | "completionRequirements">
  store: Store
  job: Job
  here: string
  sessionID: string
  background?: readonly IdleBackground[]
  steersSoFar: number
  actual?: string
  info?: unknown
  listed: ListedModel[]
  output?: string
  reply?: string
  report?: boolean
}

export async function completeRun(input: Completion) {
  const { store, cfg, job, here, sessionID, background, steersSoFar, actual, info, listed, report } = input
  const activity: string[] = []
  let decision: ContinuationDecision = { action: "skip", reason: "duplicate" }
  async function commit(duplicate: boolean, submission?: RunResult) {
    if (duplicate && !(await loadTask(store, job.task))) return
    const claimed = submission?.status ?? reportClaim(await readOptional(await reportPath(store, job.task)) ?? "")
    const prStatus: PrStatus | undefined =
      isPrLabel(job.label) && (claimed === "done" || claimed === "blocked" || claimed === "needs-decision")
        ? claimed
        : undefined
    const axis = reviewAxisOf(job.label)
    let coordinated = false
    const event = { actor: sessionID, runId: job.runId, reasons: [`${job.label} reported ${claimed ?? "no status"}`] }
    let verdict: ReturnType<typeof axisVerdict> | undefined
    const saved = await upsertTask(store, job.task, async (task) => {
      const sessionSpend = sessionSpendFrom(info, task?.spend?.sessions[sessionID])
      const spend = sessionSpend ? upsertSessionSpend(task?.spend, sessionID, sessionSpend) : undefined
      const stored = task?.worktree ?? job.worktree
      const mismatch = Boolean(stored) && here !== stored
      coordinated = Boolean(axis)
      const previous = axis === "standards" ? task?.reviewStandardsSession : task?.reviewSpecSession
      const current = axis === "standards" ? task?.reviewStandards : task?.reviewSpec
      if (duplicate || (axis && previous === sessionID && current !== "running")) return spend ? { spend } : {}
      if (axis && job.runId && previous && previous !== sessionID) return spend ? { spend } : {}
      const revision = job.reviewRevision
      const stale = Boolean(revision && (!stored || revision !== await implementationRevision(store, stored).catch(() => undefined)))
      if (stale) activity.push(`${job.task}: stale review; implementation changed during review. Send the review again.`)
      if (axis) {
        verdict = mismatch || job.moveError ? "failed" : stale ? "stale" : axisVerdict(axis, submission, input.output ?? input.reply)
        if (!submission && !input.output && input.reply && job.report && !mismatch) {
          await mkdir(path.dirname(job.report), { recursive: true })
          await writeFile(job.report, `${input.reply}\n`)
        }
        activity.push(`${job.task} ${axis}: ${verdict}.`)
      }
      const update = axis === "standards" ? { standardsRevision: revision, reviewStandards: verdict, reviewStandardsSession: sessionID }
        : axis === "spec" ? { specRevision: revision, reviewSpec: verdict, reviewSpecSession: sessionID } : {}
      const additions = (axis || job.label === "review") && !stale && !mismatch && !job.moveError
        ? collectFindings(job.runId ?? sessionID, axis ?? "review", submission?.issues ?? []) : []
      const reviewFindings = [...(task?.reviewFindings ?? []), ...additions]
      // A passing report can mark every criterion without task_submit checks. Copy those marks
      // onto the snapshot task_pr reads. A stale, mismatched, or non-passing review stays empty.
      const reviewLedger = Boolean(axis || job.label === "review")
      const reportText = [input.output, input.reply].filter(Boolean).join("\n")
      const named = parseCriteria(task?.ac?.trim()).names
      const fromReport = reviewLedger && named ? checksFromReport(reportText, named.values()) : []
      const recovered = mergeChecks(submission?.checks, fromReport)
      const approved = axis
        ? verdict === "passed"
        : submission?.status === "done" || claimed === "done" || /^verdict:[ \t]*(?:approve|passed)\b/im.test(reportText)
      const dropChecks = reviewLedger &&
        (stale || mismatch || Boolean(job.moveError) || (submission != null && submission.status !== "done") || !approved)
      if (submission && !dropChecks && recovered.length) submission.checks = recovered
      const completionRuns = recordCompletion(task?.completionRuns, job, dropChecks || !recovered.length ? undefined : recovered)
      const missing = completionBlock({ ...task, task: job.task, completionRuns }, cfg.completionRequirements)
      if (missing) activity.push(missing)
      const blocked = mandatoryBlock({ reviewFindings }) || missing
      const projected = { ...task, ...update, review: undefined }
      const finishingReview = axis ? reviewComplete(projected) : job.label === "review" && !mismatch && !stale
      // statusAfterRun delegates the run-finished event to the workflow engine.
      const candidate = axis ? (finishingReview && (task?.execution === "done" || claimed === "done") ? "done" : "in-review")
        : statusAfterRun(task, claimed, job.label, finishingReview)
      const result = blocked && candidate === "done" ? "in-review" : candidate
      if (blocked) event.reasons.push(blocked)
      if (stale) event.reasons.push("Implementation changed during review")
      if (mismatch || job.moveError) event.reasons.push("Worktree unavailable or mismatched")
      if (!blocked && claimed === "done" && result === "in-review") event.reasons.push("Required review is unfinished")
      if (spend) activity.push(`Spend for ${job.task}: ${formatSpend(spend)}.`)

      const cert = certifyModel({
        requested: job.runId ? job.requested : task?.model,
        actual,
        listed: listedModelIndex(listed),
      })
      if (cert.actual || cert.match !== "unknown") {
        const via = cert.resolved && cert.resolved !== cert.actual ? ` (resolved ${cert.resolved})` : ""
        activity.push(
          cert.match === "mismatch"
            ? `Model mismatch for ${job.task}: requested ${cert.requested ?? "(none)"}, actual ${cert.actual ?? "(unknown)"}${via}.`
            : `Model for ${job.task}: ${cert.actual ?? "(unknown)"}${via} (${cert.match}).`,
        )
      }
      const strictFlag =
        cert.match === "mismatch" && (cfg.strictActual === "flag" || cfg.strictActual === "refuse")
      return {
        completionRuns,
        ...(isPrLabel(job.label) ? {} : { status: result }),
        ...(claimed === "done" && result === "in-review" && job.label !== "review" && !axis
          ? { execution: "done" as const } : {}),
        ...(strictFlag ? { intervention: "needs-decision" as const } : {}),
        ...(prStatus ? { prStatus } : {}),
        session: sessionID,
        ...(stored ? { worktree: stored } : {}),
        ...update,
        ...(additions.length ? { reviewFindings } : {}),
        ...(blocked && claimed === "done" && result === "in-review" ? { execution: "done" as const } : {}),
        ...(axis || job.label === "review" ? {
          review: undefined, reviewRevision: axis ? undefined : revision,
          reviewStale: stale || (axis && (projected.reviewStandards === "stale" || projected.reviewSpec === "stale")) || undefined,
        } : {}),
        ...(axis && reviewSettled(projected) ? { findings: "pending" as const } : {}),
        ...(finishingReview
          ? { review: "finished" as const, findings: "pending" as const }
          : {}),
        ...(spend ? { spend } : {}),
        ...(cert.actual ? { modelActual: cert.actual } : {}),
        ...(cert.resolved ? { modelResolved: cert.resolved } : {}),
        modelMatch: cert.match,
        ...(strictFlag
          ? {
              corrected: [
                task?.corrected,
                `model mismatch: requested ${cert.requested ?? "(none)"}, actual ${cert.actual ?? "(unknown)"}`,
              ]
                .filter(Boolean)
                .join("; "),
            }
          : {}),
      }
    }, { event })
    if (duplicate) return
    const { status } = saved
    decision = decideContinuation({
      enabled: cfg.continuation && !coordinated,
      homeWatching: false,
      status, label: job.label, task: job.task, steersSoFar,
      maxRetries: cfg.continuationRetries, background, sessionID,
    })
    if (decision.action === "exhaust") {
      // A task closed meanwhile has no index entry; do not recreate its report.
      if (await readIndex(store, job.task)) {
        const report = await reportPath(store, job.task)
        const existing = await readOptional(report) ?? ""
        if (!reportClaim(existing)) {
          await mkdir(path.dirname(report), { recursive: true })
          await writeFile(report, exhaustReport(job.task, status!, cfg.continuationRetries))
        }
      }
      await upsertTask(store, job.task, { status: decision.status, session: sessionID },
        { event: { ...event, reasons: ["Continuation retries exhausted"] } })
    }
    if (decision.action === "steer" || (decision.action === "skip" && decision.reason === "background")) return
    if (decision.action === "exhaust") return decision.status
    if (job.moveError || (job.report && !report && !axis && !submission)) return "interrupted"
    return axis ? verdict ?? "superseded" : job.label === "review" ? saved.reviewStale ? "stale" : "finished" : status
  }
  if (job.runId) await observeRun(store, job.runId, sessionID, { actual, info, reportWritten: report || Boolean(input.reply && job.report && !job.moveError) }, commit)
  else await commit(false)
  return { decision: decision as ContinuationDecision, activity }
}
