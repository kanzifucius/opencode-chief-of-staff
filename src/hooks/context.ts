import type { Config } from "../config/resolve.ts"
import { applyContextHandoff } from "../policy/context.ts"
import { reviewAxisOf } from "../policy/review.ts"
import { formatModelRef } from "../config/model-cert.ts"
import type { Job } from "../routing/router.ts"
import { resolveTaskBrief } from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { formatSeams, loadTask } from "../store/tasks.ts"

export type ContextHost = {
  ctx: any
  cfg: Config
  store: Store
  liveModels: Map<string, string>
  jobOf: (sessionID: string) => Promise<Job | undefined>
}

// Outgoing model requests for bound children: inject the brief excerpt, strip write tools,
// leave `write` for an axis reviewer, and trim oversized assistant text and tool results.
export async function registerContextHook(host: ContextHost) {
  const { ctx, cfg, store, jobOf } = host
      await ctx.session.hook("context", async (event: any) => {
        const job = await jobOf(event.sessionID)
        let briefPath: string | undefined
        let briefText: string | undefined
        let source: "session" | "legacy" | undefined
        let ac: string | undefined
        let seams: string | undefined
        if (cfg.briefs && job?.task) {
          const taskFile = await loadTask(store, job.task)
          const resolved = await resolveTaskBrief(store, job.task, taskFile?.briefSession)
          if (resolved) {
            briefPath = resolved.path
            briefText = resolved.text
            source = resolved.source
            ac = resolved.entry?.ac
            seams = formatSeams(taskFile?.seams ?? resolved.entry?.seams)
          }
        }
        applyContextHandoff(event, {
          cfg,
          bound: Boolean(job),
          label: job?.label,
          briefPath,
          briefText,
          taskId: job?.task,
          source,
          ac,
          seams,
          report: event.agent === "reviewer" && reviewAxisOf(job?.label) ? job?.report : undefined,
        })
      })
}


// Live capture: remember the model OpenCode resolves for a bound child's primary request.
export async function registerLiveCapture(host: ContextHost) {
  const { ctx, liveModels, jobOf } = host
      const capture = async (event: {
        sessionID: string
        kind?: string
        model: { providerID: string; id: string; variant?: string }
      }) => {
        if (event.kind && event.kind !== "primary") return
        const job = await jobOf(event.sessionID)
        if (!job) return
        const ref = formatModelRef(event.model)
        if (ref) liveModels.set(event.sessionID, ref)
      }
      const hook = ctx.session.hook
      let warned = false
      for (const name of ["experimental.model.resolve", "model.request"] as const) {
        if (typeof hook !== "function") {
          if (!warned) {
            console.warn(
              "opencode-chief-of-staff: live model capture hooks are missing, so certification uses assistant messages and the session model.",
            )
            warned = true
          }
          break
        }
        try {
          await hook(name, capture)
        } catch (error) {
          if (!warned) {
            console.warn(
              `opencode-chief-of-staff: could not register live model capture (${error instanceof Error ? error.message : String(error)}), so certification uses assistant messages and the session model.`,
            )
            warned = true
          }
        }
      }
}
