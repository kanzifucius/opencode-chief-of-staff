import { checkTask, closeCommand, closeOf, type CloseChoice } from "../tools/close.ts"
import { projectDoctor } from "../tools/doctor.ts"
import { taskExplain } from "../tools/explain.ts"
import { taskHistory } from "../tools/history.ts"
import { chiefRecover } from "../tools/recover.ts"
import { chiefResume } from "../tools/resume.ts"
import { awaitFormAnswer, QUESTION_METADATA, type FormDef } from "../tools/forms.ts"
import { initCommand, SCOPE_FORM, scopeOf, type ScopeChoice } from "../init/command.ts"
import { PERMISSION_FORM, permissionChoiceOf } from "../init/permissions-write.ts"
import { closeBriefCommand, closeBriefOf, type CloseBriefChoice } from "../store/sessions.ts"
import { profileCommand } from "../routing/profile-command.ts"
import { briefWikiOf } from "../store/session-wiki.ts"

import type { Services } from "./services.ts"

export async function registerCommands({ ctx, cfg, here, store }: Services) {
  // /chief-init, /chief-close and /chief-close-brief register before agent transforms so a throw
  // while updating agents cannot leave the slash commands unregistered.
  // Init writes AGENTS.md and default_agent here, and builds the home skeleton when that home is known.
  // Close folds the outcome into the wiki and deletes per-task state under the home store.
  // formTimeoutMs (raw options, tests) shortens the form poll; production default is 60s.
  const rawFormTimeout = (ctx.options as { formTimeoutMs?: unknown } | undefined)?.formTimeoutMs
  const formTimeoutMs =
    typeof rawFormTimeout === "number" && Number.isFinite(rawFormTimeout) && rawFormTimeout > 0
      ? rawFormTimeout
      : 60_000
  // OpenCode drops a synthetic timeline row that has no description, and the notice row shows
  // description rather than text. Command replies pass the same report in both fields so the TUI
  // shows what was detected, written, skipped, or failed, and the model still receives the text.
  // delivery must match the slash/command invocation or the reply stays off the command path.
  // A described synthetic is projected as a pending notice as soon as it is admitted, so progress
  // notices do not need to wake the model. resume: false keeps a mid-command step from starting a turn.
  // The slash-command handler cannot toast: toasts belong to the TUI plugin.
  const say = async (sessionID: string, text: string, delivery?: "steer" | "queue") => {
    await ctx.session.synthetic({ sessionID, text, description: text, delivery })
  }
  const note = async (sessionID: string, text: string, delivery?: "steer" | "queue") => {
    await ctx.session.synthetic({ sessionID, text, description: text, delivery, resume: false })
  }

  // /profile is a routing control, so it registers even when features.init is off.
  await ctx.command.transform((editor) => {
    editor.add(profileCommand(cfg, store, say))
  })

  if (cfg.init)
    await ctx.command.transform((editor) => {
      const askForm = async (sessionID: string, form: FormDef, timeoutMs = formTimeoutMs) => {
        const created = await ctx.session.form.create({
          sessionID,
          title: form.title,
          metadata: form.metadata ?? QUESTION_METADATA,
          fields: form.fields,
        })
        return awaitFormAnswer(
          async () => {
            const detail = await ctx.session.form.get({ sessionID, formID: created.id })
            return {
              state: {
                status: detail.state.status,
                answer:
                  detail.state.status === "answered"
                    ? (detail.state.answer as Record<string, unknown>)
                    : undefined,
              },
            }
          },
          {
            timeoutMs,
            timedOutMessage: `Form timed out after ${Math.round(timeoutMs / 1000)}s with no answer`,
          },
        )
      }
      const init = initCommand(here, store, say, async () => {
        await ctx.agent.transform((agent) => {
          agent.default("chief")
        })
      }, async (sessionID): Promise<ScopeChoice> => {
        const result = await askForm(sessionID, {
          title: SCOPE_FORM.title,
          fields: [SCOPE_FORM.field],
        })
        if (result.kind === "cancelled") return "cancel"
        return scopeOf(result.answer.scope)
      }, cfg, async (sessionID) => {
        const result = await askForm(sessionID, {
          title: PERMISSION_FORM.title,
          fields: [PERMISSION_FORM.field],
        })
        if (result.kind === "cancelled") return "cancel"
        return permissionChoiceOf(result.answer.permissions)
      }, note, async (sessionID, form) => {
        const wizardTimeout = formTimeoutMs < 60_000 ? formTimeoutMs : Math.max(formTimeoutMs, 300_000)
        return await askForm(sessionID, form, wizardTimeout)
      })
      const close = closeCommand(store, cfg, say, async (sessionID, form): Promise<CloseChoice> => {
        const result = await askForm(sessionID, form)
        if (result.kind === "cancelled") return "cancel"
        return closeOf(result.answer as { task?: unknown; outcome?: unknown; force?: unknown })
      }, note)
      const closeBrief = closeBriefCommand(store, say, async (sessionID, form): Promise<CloseBriefChoice> => {
        const result = await askForm(sessionID, form)
        if (result.kind === "cancelled") return "cancel"
        return closeBriefOf(result.answer as { brief?: unknown; force?: unknown })
      }, cfg.closeRetro, note, briefWikiOf(cfg))
      editor.add(init)
      editor.add(close)
      editor.add({
        name: "chief-check",
        description: "Check completion readiness or archived evidence: /chief-check <task-id>.",
        execute: async ({ sessionID, prompt, delivery }) => {
          const text = store ? await checkTask(cfg, store, prompt?.text?.trim() ?? "").catch(error => `Check failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        },
      })
      editor.add({
        name: "chief-explain",
        description: "Explain blockers, review rules, and routing profile facts: /chief-explain <task-id>.",
        execute: async ({ sessionID, prompt, delivery }) => {
          const text = store ? await taskExplain(cfg, store, prompt?.text?.trim() ?? "", sessionID).catch(error => `Explain failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        },
      })
      editor.add({
        name: "chief-history",
        description: "Show attempts and workflow events for an active or archived task: /chief-history <task-id>.",
        execute: async ({ sessionID, prompt, delivery }) => {
          const text = store ? await taskHistory(store, prompt?.text?.trim() ?? "").catch(error => `History failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        },
      })
      editor.add({
        name: "chief-doctor",
        description: "Report project recovery actions grouped by urgency: /chief-doctor. Read-only.",
        execute: async ({ sessionID, prompt, delivery }) => {
          const text = store ? await projectDoctor(store, prompt?.text ?? "").catch(error => `Doctor failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        },
      })
      editor.add({
        name: "chief-resume",
        description: "Recommend continuation from the goal, attempts, decisions, and ready work: /chief-resume [session]. Read-only.",
        execute: async ({ sessionID, prompt, delivery }) => {
          const text = store ? await chiefResume(store, prompt?.text ?? "").catch(error => `Resume failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        },
      })
      editor.add({
        name: "chief-recover",
        description: "Apply a recovery action, or all of them: /chief-recover [checklist|closure|worktree|orphan|dependency] [task-id].",
        execute: async ({ sessionID, prompt, delivery }) => {
          const text = store ? await chiefRecover(cfg, store, prompt?.text ?? "").catch(error => `Recover failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        },
      })
      editor.add(closeBrief)
      // Spaced forms (`/chief close`, `/chief close-brief`, `/chief init`) share this dispatcher.
      editor.add({
        name: "chief",
        description:
          "Chief of staff shortcuts: `/chief close <task-id>` (same as `/chief-close`), `/chief close-brief <slug>` (same as `/chief-close-brief`), and `/chief init` (same as `/chief-init`).",
        execute: async (input) => {
          const delivery = input.delivery
          const tokens = String(input.prompt?.text ?? "").trim().split(/\s+/).filter(Boolean)
          const sub = (tokens[0] ?? "").toLowerCase()
          const rest = tokens.slice(1).join(" ")
          if (sub === "close-brief") {
            await closeBrief.execute({ sessionID: input.sessionID, delivery, prompt: { text: rest } })
            return
          }
          if (sub === "close") {
            await close.execute({ sessionID: input.sessionID, delivery, prompt: { text: rest } })
            return
          }
          if (sub === "init") {
            await init.execute({ sessionID: input.sessionID, delivery, prompt: { text: rest } })
            return
          }
          await say(
            input.sessionID,
            "Unknown /chief subcommand. Use /chief close <task-id>, /chief-close <task-id>, /chief close-brief <slug>, /chief-close-brief <slug>, /chief init, or /chief-init.",
            delivery,
          )
        },
      })
    })
}
