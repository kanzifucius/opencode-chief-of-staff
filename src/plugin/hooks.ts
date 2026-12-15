import { registerBeforeHook } from "../hooks/before.ts"
import { registerContextHook, registerLiveCapture } from "../hooks/context.ts"
import { registerIdleHook } from "../hooks/idle.ts"
import { registerPromptHook } from "../hooks/prompt.ts"
import { sessionModelFrom } from "../config/model-cert.ts"
import { makeRouter } from "../routing/router.ts"
import { loadTask } from "../store/tasks.ts"
import { installHighStakesHook, installQuestionHook } from "../agents/lockdown.ts"
import { reviewAxisOf } from "../policy/review.ts"

import type { Services } from "./services.ts"

export async function registerGuards({ ctx, cfg, store, jobOf }: Services) {
  // After a successful move, session.update denies edits outside the worktree. An axis
  // reviewer is denied the worktree too and may edit only its report. High-stakes shell/edit
  // is escalated to ask via permission.hook("evaluate"), except that report. Both fail soft when missing.
  if (cfg.worktrees && store) {
    await installHighStakesHook(ctx, async (sessionID) => {
      const job = await jobOf(sessionID)
      if (!job) return false
      const task = await loadTask(store, job.task)
      return task?.stakes === "high"
    }, async (sessionID) => {
      const job = await jobOf(sessionID)
      if (!job || !reviewAxisOf(job.label)) return undefined
      return job.report
    })
    return
  }
  await installQuestionHook(ctx)
}

export async function registerHooks(services: Services) {
  const {
    ctx, cfg, store, here, atHome, pending, jobs, activity, modelNotes, agentNotes,
    custom, jobOf, continuationSteers, liveModels,
  } = services
  if (store && atHome) {
    await registerPromptHook({ ctx, store, here, pending, jobs, activity })
  }

  const route = store && atHome
    ? makeRouter(
        cfg,
        store,
        async () => (await ctx.model.list()).data,
        pending,
        activity,
        [...modelNotes, ...agentNotes],
        { allow: custom.allow },
        async (sessionID) => {
          const info = await ctx.session.get({ sessionID }).catch(() => undefined)
          return sessionModelFrom(info)
        },
      )
    : undefined

  await registerBeforeHook({ ctx, cfg, store, here, atHome, route, jobOf, activity })

  if (store)
    await registerIdleHook({ ctx, cfg, store, here, atHome, activity, continuationSteers, liveModels, jobOf })

  if (store)
    await registerContextHook({ ctx, cfg, store, liveModels, jobOf })

  if (store && cfg.liveCapture)
    await registerLiveCapture({ ctx, cfg, store, liveModels, jobOf })
}
