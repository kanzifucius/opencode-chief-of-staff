import { completeRun } from "../application/complete-run.ts"
import type { Plugin } from "@opencode/plugin"
import { reportStamp } from "../store/runs.ts"
import { readOptional } from "../store/optional.ts"
import type { Config } from "../config/resolve.ts"
import {
  pickActualModel,
  type ListedModel,
} from "../config/model-cert.ts"
import { lastAssistantText, reviewAxisOf } from "../policy/review.ts"
import type { Job } from "../routing/router.ts"
import { exists, fromHome, type Store } from "../store/paths.ts"
import { loadTask } from "../store/tasks.ts"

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
    const fresh = axisEarly && job.report && !homeWatching && !mismatch && await reportStamp(job.report) !== job.previousReport
    const output = fresh && job.report ? await readOptional(job.report) : undefined
    const report = axisEarly ? Boolean(output?.trim()) : job.report ? await exists(job.report) : undefined
    if (activity && job.call && activity.has(job.call)) {
      const warn = !homeWatching && mismatch && stored
        ? ` Warning: ${job.task} ran in ${fromHome(store.home, here)}, not the worktree on its task (${fromHome(store.home, stored)}).`
        : ""
      activity.get(job.call)!.push(
        `${job.task} (${job.label}) finished.${warn}${job.report ? (report ? " Report written." : " No report file.") : ""}`,
      )
    }
    if (homeWatching) return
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
    const result = await completeRun({
      output, reply: axisEarly ? lastAssistantText(messages) : undefined,
      store, cfg, here, job, sessionID: event.sessionID, background: event.background,
      steersSoFar: continuationSteers.get(event.sessionID) ?? 0, actual, info, listed, report,
    })
    liveModels.delete(event.sessionID)
    if (job.call) activity?.get(job.call)?.push(...result.activity)
    const { decision } = result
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
