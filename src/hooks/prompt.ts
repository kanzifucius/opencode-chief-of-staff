import { bindRun } from "../store/runs.ts"
import { applyWorktreeLock } from "../agents/lockdown.ts"
import { REF, type Job } from "../routing/router.ts"
import { isReviewLabel, reviewAxisOf } from "../policy/review.ts"
import { delegationPatch } from "../policy/task-lifecycle.ts"
import type { Store } from "../store/paths.ts"
import { fromHome, real } from "../store/paths.ts"
import { prReportPath, reportPath } from "../store/layout.ts"
import { isPrLabel, upsertTask } from "../store/tasks.ts"
import { loadWorktree, type Worktree } from "../store/worktrees.ts"

export type PromptHost = {
  ctx: any
  store: Store
  here: string
  pending: Map<string, Job>
  jobs: Map<string, Job | undefined>
  activity: Map<string, string[]> | undefined
}

// A new child's first prompt carries the reference the router put there.
export async function registerPromptHook(host: PromptHost) {
  const { ctx, store, here, pending, jobs, activity } = host
      await ctx.session.hook("prompt", async (event: any) => {
        const ref = REF.exec(JSON.stringify(event.prompt))?.[1]
        if (!ref) return
        const job = await bindRun(store, ref, event.sessionID)
        pending.delete(ref)
        if (!job) return
        let dir = here
        let error: string | undefined
        if (job.worktree) {
          error = await ctx.session.move({ sessionID: event.sessionID, directory: job.worktree }).then(() => undefined, (e: any) => String(e))
          const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
          if (info) dir = await real(info.location.directory)
        }
        let locked: "locked" | "missing" | "skipped" | undefined
        if (!error && job.worktree) {
          const record = await loadWorktree(store, job.task).catch(() => undefined)
          locked = await applyWorktreeLock(ctx, {
            sessionID: event.sessionID,
            home: store.home,
            worktree: job.worktree,
            clone: record?.clone,
            report: reviewAxisOf(job.label) ? job.report : undefined,
            extraWritablePath: isPrLabel(job.label) ? await prReportPath(store, job.task) : undefined,
          })
          if (locked !== "locked") error = `could not lock edits to the worktree (${locked}); refusing to run unrestricted`
        }
        jobs.set(event.sessionID, error ? { ...job, moveError: error } : job)
        if (activity && job.call) {
          const lines = activity.get(job.call) ?? []
          lines.push(
            error
              ? `Could not move ${job.task} into ${job.worktree}: ${error}`
              : job.worktree
                ? `Bound ${job.task} to ${fromHome(store.home, job.worktree)}.`
                : `Started ${job.task} (${job.label}) in ${fromHome(store.home, dir)}.`,
          )
          if (locked === "locked" && job.worktree)
            lines.push(
              reviewAxisOf(job.label) && job.report
                ? `Locked ${job.task} so the reviewer may write only its report.`
                : `Locked edits to ${fromHome(store.home, job.worktree)}.`,
            )
          activity.set(job.call, lines)
        }
        const axis = reviewAxisOf(job.label)
        await upsertTask(store, job.task, task => ({
          ...(axis ? {
            review: undefined,
            reviewStandards: axis === "standards" ? "running" : task?.reviewStandards ?? "pending",
            reviewSpec: axis === "spec" ? "running" : task?.reviewSpec ?? "pending",
            ...(axis === "standards" ? { reviewStandardsSession: event.sessionID } : { reviewSpecSession: event.sessionID }),
          } : {}),
          ...delegationPatch(isPrLabel(job.label), isReviewLabel(job.label)),
          label: job.label,
          worktree: job.worktree,
          session: event.sessionID,
        }), { event: { actor: event.sessionID, runId: ref, reasons: [`Started ${job.label}`] } })
      })
}
