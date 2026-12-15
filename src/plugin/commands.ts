import { checkTask, closeCommand, closeOf, type CloseChoice } from "../tools/close.ts"
import { projectDoctor } from "../tools/doctor.ts"
import { taskExplain } from "../tools/explain.ts"
import { chiefRecover } from "../tools/recover.ts"
import { awaitFormAnswer, QUESTION_METADATA, type FormDef } from "../tools/forms.ts"
import { initCommand } from "../init/command.ts"
import { closeBriefCommand, closeBriefOf, type CloseBriefChoice } from "../store/sessions.ts"
import { profileCommand } from "../routing/profile-command.ts"
import { briefWikiOf } from "../store/session-wiki.ts"

import type { Services } from "./services.ts"

export async function registerCommands({ ctx, cfg, here, store }: Services) {
  // /chief-init, /chief-close and /chief register before agent transforms so a throw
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
      }, cfg)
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
      const read = (run: (text: string, sessionID: string) => Promise<string>, label: string) =>
        async ({ sessionID, prompt, delivery }: { sessionID: string; prompt?: { text?: string }; delivery?: "steer" | "queue" }) => {
          const text = store ? await run(prompt?.text?.trim() ?? "", sessionID).catch(error => `${label} failed: ${error}`) : "No home repo was found."
          await say(sessionID, text, delivery)
        }
      // One dispatcher serves the spaced forms: /chief <sub> [args].
      const subcommands: Record<string, (input: { sessionID: string; delivery?: "steer" | "queue"; prompt?: { text?: string } }) => Promise<void> | void> = {
        close: (input) => close.execute(input),
        "close-brief": (input) => closeBrief.execute(input),
        init: (input) => init.execute(input),
        check: read((text) => checkTask(cfg, store!, text), "Check"),
        explain: read((text, sessionID) => taskExplain(cfg, store!, text, sessionID), "Explain"),
        doctor: read((text) => projectDoctor(store!, text), "Doctor"),
        recover: read((text) => chiefRecover(cfg, store!, text), "Recover"),
      }
      editor.add(init)
      editor.add(close)
      editor.add({
        name: "chief",
        description:
          "Chief of staff shortcuts: `/chief close <task-id>`, `/chief close-brief <slug>`, `/chief init`, `/chief check <task-id>` (close readiness), `/chief explain <task-id>` (blockers and routing), `/chief doctor` (read-only recovery report) and `/chief recover [checklist|closure|worktree|orphan|dependency] [task-id]`. `/chief-init` and `/chief-close` also work on their own.",
        execute: async (input) => {
          const tokens = String(input.prompt?.text ?? "").trim().split(/\s+/).filter(Boolean)
          const sub = (tokens[0] ?? "").toLowerCase()
          const run = Object.hasOwn(subcommands, sub) ? subcommands[sub] : undefined
          if (run) {
            await run({ sessionID: input.sessionID, delivery: input.delivery, prompt: { text: tokens.slice(1).join(" ") } })
            return
          }
          await say(
            input.sessionID,
            `Unknown /chief subcommand. Use /chief ${Object.keys(subcommands).join(", /chief ")}.`,
            input.delivery,
          )
        },
      })
    })
}
