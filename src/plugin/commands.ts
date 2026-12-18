import { checkTask, closeCommand, closeOf, type CloseChoice } from "../tools/close.ts"
import { projectDoctor } from "../tools/doctor.ts"
import { taskExplain } from "../tools/explain.ts"
import { chiefRecover } from "../tools/recover.ts"
import { awaitFormAnswer, QUESTION_METADATA, type FormDef } from "../tools/forms.ts"
import { agentWarnings } from "../routing/router.ts"
import { initCommand } from "../init/command.ts"
import { auditCommand } from "../tools/areas-audit.ts"
import { cloneRepos, formatCloneReport } from "../tools/clone.ts"
import { closeSessionCommand, closeSessionOf, type CloseSessionChoice } from "../store/sessions.ts"
import { profileCommand } from "../routing/profile-command.ts"
import { docWikiOf } from "../store/session-wiki.ts"

import { recoverActions, recoverAliases } from "../tools/recover.ts"
import type { RecoveryAction } from "../store/recover.ts"
import { chiefDescription, dispatchSubcommand, type Subcommand, type SubcommandInput } from "./subcommands.ts"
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

  // /profile is a routing control, so it registers.
  await ctx.command.transform((editor) => {
    editor.add(profileCommand(cfg, store, say))
  })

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
      }, cfg, async () => {
        const listed = (await ctx.agent.list()).data as { id: string }[]
        return agentWarnings(cfg, listed)
      })
      const close = closeCommand(store, cfg, say, async (sessionID, form): Promise<CloseChoice> => {
        const result = await askForm(sessionID, form)
        if (result.kind === "cancelled") return "cancel"
        return closeOf(result.answer as { task?: unknown; outcome?: unknown; force?: unknown })
      }, note)
      const closeSession = closeSessionCommand(store, say, async (sessionID, form): Promise<CloseSessionChoice> => {
        const result = await askForm(sessionID, form)
        if (result.kind === "cancelled") return "cancel"
        return closeSessionOf(result.answer as { doc?: unknown; force?: unknown })
      }, cfg.closeRetro, note, docWikiOf(cfg))
      const needsHome = (run: (input: SubcommandInput) => Promise<string>, label: string) =>
        async (input: SubcommandInput) => (store ? run(input).catch((error) => `${label} failed: ${error}`) : "No home repo was found.")
      // One spec per subcommand drives the dispatcher, the unknown-subcommand reply and the /chief description.
      const specs: Record<string, Subcommand> = {
        init: {
          summary: "Create or update the state folder, wiki, AGENTS.md, agents and glue skills. Safe to re-run.",
          args: [],
          run: async ({ sessionID, delivery }) => { await init.execute({ sessionID, delivery }) },
        },
        clone: {
          summary: "Clone sub-repos from their area pointers: every missing one, or one area or repo. Add `dry-run` to only list them.",
          args: [
            { name: "dry-run", kind: "flag" },
            { name: "target", kind: "text" },
          ],
          run: needsHome(async ({ sessionID, delivery, args }) => {
            if (!cfg.areas) return "Cloning reads area files, and features.areas is off. Turn it on, or clone under repos/ yourself."
            if (args["dry-run"] !== true) await note(sessionID, "Cloning missing sub-repos from their area pointers…", delivery)
            const report = await cloneRepos(cfg, store!, { target: args.target as string | undefined, dryRun: args["dry-run"] === true })
            return formatCloneReport(report, cfg)
          }, "Clone"),
        },
        close: {
          summary: "Close a finished task with the same gates as `task_close`. Add an outcome line, or `force` to abandon.",
          args: [
            { name: "task", kind: "task", required: true, source: "live" },
            { name: "outcome", kind: "text" },
            { name: "force", kind: "flag" },
          ],
          pick: "self",
          run: async ({ sessionID, delivery, args }) => {
            await close.execute({ sessionID, delivery, args: args.task ? { task: String(args.task), outcome: args.outcome as string | undefined, force: args.force === true } : undefined })
          },
        },
        "close-session": {
          summary: "Archive a session, like `session_close`. Add `force` to archive with open checklist tasks.",
          args: [
            { name: "session", kind: "session", required: true },
            { name: "force", kind: "flag" },
          ],
          pick: "self",
          run: async ({ sessionID, delivery, args }) => {
            await closeSession.execute({ sessionID, delivery, args: args.session ? { doc: String(args.session), force: args.force === true } : undefined })
          },
        },
        check: {
          summary: "Close readiness: criteria, evidence, review, findings and the next action. Read-only.",
          args: [{ name: "task", kind: "task", required: true }],
          run: needsHome(async ({ args }) => checkTask(cfg, store!, String(args.task)), "Check"),
        },
        explain: {
          summary: "Blockers, review rules and routing for one task, then one next action. Read-only.",
          args: [{ name: "task", kind: "task", required: true }],
          run: needsHome(async ({ sessionID, args }) => taskExplain(cfg, store!, String(args.task), sessionID), "Explain"),
        },
        doctor: {
          summary: "Read-only recovery report grouped by urgency.",
          args: [],
          run: needsHome(async () => projectDoctor(store!, "", cfg), "Doctor"),
        },
        recover: {
          summary: "Apply the recovery actions the doctor names, limited to one action or task when given.",
          args: [
            { name: "action", kind: "enum", values: recoverActions, aliases: recoverAliases },
            { name: "task", kind: "task" },
          ],
          run: needsHome(async ({ args }) => chiefRecover(cfg, store!, {
            action: args.action as RecoveryAction | undefined,
            task: args.task as string | undefined,
          }), "Recover"),
        },
      }
      const ask = async (sessionID: string, form: FormDef) => {
        const result = await askForm(sessionID, form)
        return result.kind === "cancelled" ? undefined : (result.answer as Record<string, unknown>)
      }
      editor.add(init)
      editor.add(close)
      editor.add(auditCommand(cfg, store, say))
      editor.add({
        name: "chief",
        description: chiefDescription(specs),
        execute: (input) => dispatchSubcommand({ specs, store, say, ask }, input),
      })
    })
}
