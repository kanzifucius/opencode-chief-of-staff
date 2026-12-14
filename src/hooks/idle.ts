import { readOptional } from "../store/optional.ts"
import type { Plugin } from "@opencode/plugin"
import { mkdir, writeFile } from "node:fs/promises"
import type { Config } from "../config/resolve.ts"
import { decideContinuation, exhaustReport } from "../policy/continuation.ts"
import { formatSpend, sessionSpendFrom, upsertSessionSpend } from "../store/cost.ts"
import {
  certifyModel,
  listedModelIndex,
  pickActualModel,
  type ListedModel,
} from "../config/model-cert.ts"
import { lastAssistantText, reviewAxisOf } from "../policy/review.ts"
import type { Job } from "../routing/router.ts"
import { exists, fromHome, type Store } from "../store/paths.ts"
import { isPrLabel, loadTask, reportClaim, statusAfterRun, upsertTask, type PrStatus } from "../store/tasks.ts"

export type IdleHost = {
  ctx: Pick<Plugin.Context, "session" | "model">
  cfg: Config
  store: Store
  here: string
  atHome: boolean
  activity: Map<string, string[]> | undefined
  continuationSteers: Map<string, number>
  liveModels: Map<string, string>
  jobOf: (sessionID: string) => Promise<Job | undefined>
}

// When a child finishes, record where it actually ran and whether it left its report.
export async function registerIdleHook(host: IdleHost) {
  const { ctx, cfg, store, here, atHome, activity, continuationSteers, liveModels, jobOf } = host
      await ctx.session.hook("experimental.idle", async (event) => {
        const job = await jobOf(event.sessionID)
        if (!job) return
        const task = await loadTask(store, job.task)
        const stored = task?.worktree ?? job.worktree
        // The home instance's directory stays the home repo after a successful move. That instance is
        // not the run. A mismatch is this run's directory differing from the worktree on the task.
        const homeWatching = Boolean(atHome && stored && here !== stored && !job.moveError)
        const mismatch = Boolean(stored) && here !== stored
        const axisEarly = reviewAxisOf(job.label)
        if (axisEarly && cfg.reviewAxes && job.report && !(await exists(job.report))) {
          const messages = await ctx.session.context?.({ sessionID: event.sessionID }).catch(() => undefined)
          const reply = lastAssistantText(messages)
          if (reply) {
            await mkdir(store.file("reports"), { recursive: true })
            await writeFile(job.report, reply.endsWith("\n") ? reply : `${reply}\n`)
          }
        }
        const report = job.report ? await exists(job.report) : undefined
        if (activity && job.call && activity.has(job.call)) {
          const warn = !homeWatching && mismatch && stored
            ? ` Warning: ${job.task} ran in ${fromHome(store.home, here)}, not the worktree on its task (${fromHome(store.home, stored)}).`
            : ""
          activity.get(job.call)!.push(
            `${job.task} (${job.label}) finished.${warn}${job.report ? (report ? " Report written." : " No report file.") : ""}`,
          )
        }
        let status = task?.status
        if (!homeWatching) {
          const text = await readOptional(store.file("reports", `${job.task}.md`)) ?? ""
          const claimed = reportClaim(text)
          const prStatus: PrStatus | undefined =
            isPrLabel(job.label) && (claimed === "done" || claimed === "blocked" || claimed === "needs-decision")
              ? claimed
              : undefined
          // Host session cost (Session.Info.cost / tokens). Skip quietly when the host does not expose it.
          const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
          // Certify requested vs actual model (live capture, then assistant messages, then session selection).
          let listed: ListedModel[] = []
          try {
            listed = ((await ctx.model.list()).data ?? []) as ListedModel[]
          } catch {
            listed = []
          }
          const messages = await ctx.session.context?.({ sessionID: event.sessionID }).catch(() => undefined)
          const actual = pickActualModel({
            live: liveModels.get(event.sessionID),
            messages,
            sessionInfo: info,
          })
          await upsertTask(store, job.task, (task) => {
            const sessionSpend = sessionSpendFrom(info, task?.spend?.sessions[event.sessionID])
            const spend = sessionSpend ? upsertSessionSpend(task?.spend, event.sessionID, sessionSpend) : undefined
            const stored = task?.worktree ?? job.worktree
            const mismatch = Boolean(stored) && here !== stored
            const axis = reviewAxisOf(job.label)
            const axisDone = Boolean(axis && cfg.reviewAxes && !mismatch)
            const previous = axis === "standards" ? task?.reviewStandardsSession : task?.reviewSpecSession
            if (axisDone && previous === event.sessionID) {
              status = task?.status
              liveModels.delete(event.sessionID)
              return spend ? { spend } : {}
            }
            const standardsDone = axis === "standards" ? axisDone || task?.reviewStandards === "finished" : task?.reviewStandards === "finished"
            const specDone = axis === "spec" ? axisDone || task?.reviewSpec === "finished" : task?.reviewSpec === "finished"
            const finishingReview =
              (job.label === "review" && !mismatch) || (axisDone && Boolean(standardsDone) && Boolean(specDone))
            status = statusAfterRun(task, claimed, job.label, finishingReview, true)
            if (activity && job.call && activity.has(job.call) && spend)
              activity.get(job.call)!.push(`Spend for ${job.task}: ${formatSpend(spend)}.`)

            const cert = certifyModel({
              requested: task?.model,
              actual,
              listed: listedModelIndex(listed),
            })
            liveModels.delete(event.sessionID)
            if (activity && job.call && activity.has(job.call) && (cert.actual || cert.match !== "unknown")) {
              const via = cert.resolved && cert.resolved !== cert.actual ? ` (resolved ${cert.resolved})` : ""
              activity.get(job.call)!.push(
                cert.match === "mismatch"
                  ? `Model mismatch for ${job.task}: requested ${cert.requested ?? "(none)"}, actual ${cert.actual ?? "(unknown)"}${via}.`
                  : `Model for ${job.task}: ${cert.actual ?? "(unknown)"}${via} (${cert.match}).`,
              )
            }
            const strictFlag =
              cert.match === "mismatch" && (cfg.strictActual === "flag" || cfg.strictActual === "refuse")
            if (strictFlag) status = "needs-decision"
            return {
              status,
              ...(prStatus ? { prStatus } : {}),
              session: event.sessionID,
              ...(stored ? { worktree: stored } : {}),
              ...(axis === "standards" && axisDone ? { reviewStandards: "finished" as const, reviewStandardsSession: event.sessionID } : {}),
              ...(axis === "spec" && axisDone ? { reviewSpec: "finished" as const, reviewSpecSession: event.sessionID } : {}),
              ...(finishingReview && (job.label === "review" || axisDone)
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
          })
        }

        const decision = decideContinuation({
          enabled: cfg.continuation,
          homeWatching,
          status,
          label: job.label,
          task: job.task,
          steersSoFar: continuationSteers.get(event.sessionID) ?? 0,
          maxRetries: cfg.continuationRetries,
          background: event.background,
          sessionID: event.sessionID,
        })
        switch (decision.action) {
          case "skip":
            if (decision.reason === "terminal-or-waiting") continuationSteers.delete(event.sessionID)
            break
          case "steer":
            continuationSteers.set(event.sessionID, decision.attempt)
            await ctx.session.synthetic({ sessionID: event.sessionID, text: decision.text })
            break
          case "exhaust": {
            continuationSteers.delete(event.sessionID)
            const reportPath = store.file("reports", `${job.task}.md`)
            const existing = await readOptional(reportPath) ?? ""
            if (!reportClaim(existing)) {
              await mkdir(store.file("reports"), { recursive: true })
              await writeFile(reportPath, exhaustReport(job.task, status!, cfg.continuationRetries))
            }
            await upsertTask(store, job.task, {
              status: decision.status,
              session: event.sessionID,
              ...(stored ? { worktree: stored } : {}),
            })
            await ctx.session.synthetic({
              sessionID: event.sessionID,
              text: decision.text,
              resume: false,
            })
            break
          }
          default: {
            const never: never = decision
            throw new Error(never)
          }
        }
      })
}
