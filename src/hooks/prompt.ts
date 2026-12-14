import { applyWorktreeLock } from "../agents/lockdown.ts"
import { REF, type Job } from "../routing/router.ts"
import { isReviewLabel } from "../policy/review.ts"
import type { Store } from "../store/paths.ts"
import { fromHome, real } from "../store/paths.ts"
import { isPrLabel, titleFromBrief, upsertTask } from "../store/tasks.ts"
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
        const job = ref ? pending.get(ref) : undefined
        if (!ref || !job) return
        pending.delete(ref)
        let dir = here
        let error: string | undefined
        if (job.worktree) {
          error = await ctx.session.move({ sessionID: event.sessionID, directory: job.worktree }).then(() => undefined, (e: any) => String(e))
          const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
          if (info) dir = await real(info.location.directory)
        }
        jobs.set(event.sessionID, error ? { ...job, moveError: error } : job)
        let locked: "locked" | "missing" | "skipped" | undefined
        if (!error && job.worktree) {
          const record = await loadWorktree(store, job.task).catch(() => undefined)
          locked = await applyWorktreeLock(ctx, {
            sessionID: event.sessionID,
            home: store.home,
            worktree: job.worktree,
            clone: record?.clone,
          })
        }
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
            lines.push(`Locked edits to ${fromHome(store.home, job.worktree)}.`)
          activity.set(job.call, lines)
        }
        await upsertTask(store, job.task, {
          ...(isPrLabel(job.label) ? {} : { status: isReviewLabel(job.label) ? "in-review" : "running" }),
          label: job.label,
          worktree: job.worktree,
          session: event.sessionID,
          title: await titleFromBrief(store, job.task),
        })
      })
}
