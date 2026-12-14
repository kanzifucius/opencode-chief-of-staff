import { Plugin } from "@opencode/plugin"
import { agentSpecs } from "./agents/prompts.ts"
import { areaStartupWarnings, indexTool, loadAreas } from "./tools/areas.ts"
import { closeCommand, closeOf, closeTool, type CloseChoice } from "./tools/close.ts"
import { discoverableAgents, PACKAGE, parseDelegate, resolveConfig, stateDirOf, type Config } from "./config/resolve.ts"
import { registerBeforeHook } from "./hooks/before.ts"
import { registerContextHook, registerLiveCapture } from "./hooks/context.ts"
import { registerIdleHook } from "./hooks/idle.ts"
import { registerPromptHook } from "./hooks/prompt.ts"
import { awaitFormAnswer, type FormDef } from "./tools/forms.ts"
import { sessionModelFrom } from "./config/model-cert.ts"
import { formatInit, initAt, initCommand, initHome, SCOPE_FORM, scopeOf, type ScopeChoice } from "./init/command.ts"
import { PERMISSION_FORM, permissionChoiceOf } from "./init/permissions-write.ts"
import { mapTool } from "./tools/maps.ts"
import { bugLoopTool } from "./tools/bug.ts"
import { openTool, seamsTool } from "./tools/open.ts"
import { specWriteTool } from "./tools/spec.ts"
import { ticketApproveTool, ticketDraftTool } from "./tools/tickets.ts"
import { prototypeTool } from "./tools/prototype.ts"
import {
  briefCloseTool,
  briefRetroTool,
  briefDecideTool,
  briefEnsureTool,
  briefGrillTool,
  briefMigrateTool,
  briefResumeTool,
  closeBriefCommand,
  closeBriefOf,
  type CloseBriefChoice,
} from "./store/sessions.ts"
import { axisReportName, reviewAxisOf } from "./policy/review.ts"
import { profileCommand } from "./routing/profile-command.ts"
import { missingProfileModels, profileProviders } from "./routing/profiles.ts"
import { agentWarnings, makeRouter, modelWarnings, tierProvidersPresent, type Job } from "./routing/router.ts"
import { complexityTool, findingsTool, sizeTool, stakesTool } from "./tools/sizing.ts"
import { findHome, openStore, resolveStateDir } from "./store/paths.ts"
import { briefWikiOf } from "./store/session-wiki.ts"
import { statusTool } from "./tools/status.ts"
import { isPrLabel, loadTask, taskForSession } from "./store/tasks.ts"
import { installHighStakesHook } from "./agents/lockdown.ts"
import { prTool } from "./tools/pr.ts"
import { verifyTool } from "./tools/verify.ts"
import { worktreeRemoveTool, worktreeTool } from "./store/worktrees.ts"


// Names the home instance registers, in registration order. Tests compare the stub host to this list.
export function registeredToolNames(cfg: Config): string[] {
  const names = ["task_open", "task_seams", "task_prototype", "task_bug_loop"]
  if (cfg.briefs) {
    names.push(
      "brief_ensure",
      "brief_resume",
      "brief_close",
      "brief_retro",
      "brief_migrate",
      "brief_decide",
      "brief_grill",
    )
    if (cfg.spec) names.push("spec_write", "ticket_draft", "ticket_approve")
  }
  if (cfg.sizing) names.push("task_size")
  if (cfg.complexity) names.push("task_complexity")
  names.push("task_stakes", "task_findings", "task_verify", "task_pr", "repo_map")
  if (cfg.worktrees) names.push("task_worktree", "task_worktree_remove")
  names.push("task_close")
  if (cfg.status) names.push("task_status")
  if (cfg.areas) names.push("repo_index")
  return names
}

type RunningTool = {
  name: string
  options?: { codemode?: boolean }
  execute: (
    input: any,
    context?: any,
  ) => Promise<{ content?: string; metadata?: Record<string, unknown> }>
}

const requiredToolWarned = new Set<string>()

// pr-creator and any [pr] map target must call task_pr and task_verify by name.
// Catalog-only tools (codemode left default) are unreachable when Code Mode is on.
export function requiredToolWarnings(
  cfg: Config,
  tools: Record<string, { options?: { codemode?: boolean } } | undefined>,
): string[] {
  const agents = new Set<string>()
  const mapped = parseDelegate(cfg.delegate).get("pr")
  if (mapped) agents.add(mapped.agent)
  if (cfg.prCreator) agents.add("pr-creator")
  const warnings: string[] = []
  for (const agent of [...agents].sort()) {
    for (const name of ["task_pr", "task_verify"] as const) {
      const tool = tools[name]
      if (!tool) {
        warnings.push(
          `${agent} is mapped for [pr], but ${name} is not registered. The agent cannot call ${name} by name.`,
        )
        continue
      }
      if (tool.options?.codemode !== false) {
        warnings.push(
          `${agent} is mapped for [pr], but ${name} stays in the Code Mode catalog. Register it as a direct tool so the agent can call ${name} by name.`,
        )
      }
    }
  }
  return warnings
}

// The tool row shows `title` while the call runs and again when it finishes. The result text is unchanged.
function withActivity<T extends RunningTool>(tool: T): T {
  return {
    ...tool,
    execute: async (input, context) => {
      const task =
        input && typeof input === "object" && "task" in input && (input as { task?: unknown }).task
          ? ` ${(input as { task: string }).task}`
          : ""
      await context?.progress?.({ title: `${tool.name}${task}` })
      const result = await tool.execute(input, context)
      const title = String(result?.content ?? "").split("\n").find((line) => line.trim()) || `${tool.name}${task}`
      return { ...result, metadata: { ...result?.metadata, title } }
    },
  } as T
}

export default Plugin.define({
  id: PACKAGE.name,
  async setup(ctx) {
    const base = resolveConfig(ctx.options)
    // A session moved into a sub-repo worktree is served by a second instance of this plugin, located there.
    // Both instances register the agents and the guards; only the one in the home repo routes delegations.
    const { here, home } = await findHome(ctx.location.directory, base)
    const stateDir = home ? await resolveStateDir(home, base) : stateDirOf(base)
    const cfg = { ...base, stateDir }
    const atHome = home === here
    const store = home ? openStore(home, stateDir) : undefined
    const pending = new Map<string, Job>()
    const jobs = new Map<string, Job | undefined>()
    // Idle steers already injected for a bound session (continuation enforcer).
    const continuationSteers = new Map<string, number>()
    // Last model seen on experimental.model.resolve / model.request for a bound child (liveCapture).
    const liveModels = new Map<string, string>()
    const activity = cfg.narrate ? new Map<string, string[]>() : undefined
    let modelNotes: string[] = []
    let agentNotes: string[] = []
    let areaIssues: Awaited<ReturnType<typeof loadAreas>>["issues"] = []
    if (atHome) {
      try {
        const listed = (await ctx.model.list()).data
        const listedProviders =
          [...new Set(listed.map((model: { providerID?: string }) => model.providerID).filter(Boolean))].sort().join(", ") ||
          "none"
        if (cfg.routing === "profile") {
          // Profile routing does not walk models.tiers. Warn or refuse on the profile models themselves.
          // An empty list, or a list with none of the profile providers, stays a warning.
          const profileReady = [...profileProviders(cfg)].some((provider) =>
            listed.some((model: { providerID?: string }) => model.providerID === provider),
          )
          const missingProfiles = missingProfileModels(cfg, listed)
          if (!listed.length) {
            modelNotes = [
              "Could not validate profile models: the live model list is empty. Profile routing is the default; set models.routing to \"tiers\" to use the label table.",
            ]
          } else if (!profileReady) {
            modelNotes = [
              `Profile providers are not in the live model list yet, so models.strictTiers did not refuse (available providers: ${listedProviders}). Define the github-copilot tier aliases, or set models.routing to "tiers".`,
            ]
          } else if (missingProfiles.length) {
            modelNotes = [
              `These profile models are not live: ${missingProfiles.join(", ")}. Define the github-copilot tier aliases, change models.profiles, or set models.routing to "tiers".`,
            ]
          }
          if (
            cfg.strictTiers === "refuse" &&
            listed.length > 0 &&
            profileReady &&
            missingProfiles.length > 0
          ) {
            throw new Error(
              `models.strictTiers is refuse and these profile models are not live: ${missingProfiles.join(", ")}. Define the github-copilot tier aliases, change models.profiles, or set models.routing to "tiers". Set models.strictTiers to off to warn instead.`,
            )
          }
        } else {
          const checked = modelWarnings(cfg, listed)
          modelNotes = checked.warnings
          // Refuse only when the live list is non-empty, at least one configured tier provider is
          // present (so we are not looking at an unrelated partial load), and a *required* tier
          // (cheap/wide/mid/strong — not optional review) has no live model.
          // An empty list, or a list with none of the tier providers, stays a warning.
          const providersReady = tierProvidersPresent(cfg, listed)
          if (!providersReady && listed.length > 0) {
            modelNotes = [
              ...modelNotes,
              `Tier providers are not in the live model list yet, so models.strictTiers did not refuse (available providers: ${listedProviders}).`,
            ]
          }
          if (
            cfg.strictTiers === "refuse" &&
            listed.length > 0 &&
            providersReady &&
            checked.emptyRequiredTiers.length > 0
          ) {
            const detail = checked.emptyRequiredTiers
              .map((tier) => `"${tier}" (${(cfg.tiers[tier] ?? []).join(", ") || "no entries"})`)
              .join("; ")
            throw new Error(
              `models.strictTiers is refuse and these tiers have no live models: ${detail}. Fix models.tiers / provider aliases, or set models.strictTiers to off.`,
            )
          }
        }
      } catch (error) {
        if (cfg.strictTiers === "refuse" && error instanceof Error && error.message.includes("models.strictTiers is refuse"))
          throw error
        modelNotes = [`Could not read the model list (${error instanceof Error ? error.message : String(error)}), so tier names were not checked.`]
      }
      for (const warning of modelNotes) console.warn(`opencode-chief-of-staff: ${warning}`)
      if (cfg.areas && home) {
        try {
          areaIssues = (await loadAreas(cfg, home)).issues
          for (const warning of await areaStartupWarnings(cfg, home)) console.warn(warning)
        } catch (error) {
          console.warn(
            `opencode-chief-of-staff: could not validate area files (${error instanceof Error ? error.message : String(error)}).`,
          )
        }
      }
    }

    // Optional discovery fills the `[agent/<name>]` allowlist and chief prompt descriptions.
    // Permissions stay per-id (never `subagent *`). User agent files are never created or overwritten here.
    // The same list also soft-checks mapped / allowlisted ids (warn once; never refuse the route).
    const discovered: { id: string; description?: string }[] = []
    const needAgentList =
      cfg.discoverAgents || parseDelegate(cfg.delegate).size > 0 || cfg.allowAgents.length > 0
    let listedAgents: { id: string; description?: string; mode?: string; hidden?: boolean }[] = []
    let listedAgentsOk = false
    if (atHome && needAgentList) {
      try {
        listedAgents = (await ctx.agent.list()).data
        listedAgentsOk = true
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        console.warn(`opencode-chief-of-staff: could not list agents (${detail}).`)
        if (parseDelegate(cfg.delegate).size > 0 || cfg.allowAgents.length > 0)
          agentNotes = [`Could not list agents (${detail}), so mapped and allowlisted agent ids were not checked.`]
      }
    }
    if (cfg.discoverAgents && listedAgentsOk) {
      discovered.push(
        ...discoverableAgents(listedAgents).map((agent) => ({
          id: agent.id,
          description: agent.description,
        })),
      )
    }
    if (atHome && listedAgentsOk) {
      agentNotes = agentWarnings(cfg, listedAgents)
      for (const warning of agentNotes) console.warn(`opencode-chief-of-staff: ${warning}`)
    } else if (atHome) {
      for (const warning of agentNotes) console.warn(`opencode-chief-of-staff: ${warning}`)
    }
    const custom = {
      allow: [...new Set([...cfg.allowAgents, ...discovered.map((agent) => agent.id)])],
      descriptions: Object.fromEntries(
        discovered
          .filter((agent) => agent.description)
          .map((agent) => [agent.id, agent.description!]),
      ),
    }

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

    if (cfg.agents) {
      try {
        await ctx.agent.transform((editor) => {
          for (const spec of agentSpecs(cfg, custom, areaIssues))
            editor.update(spec.id, (agent) => {
              agent.description = spec.description
              agent.mode = spec.mode
              agent.system = spec.prompt
              agent.permissions = [...(agent.permissions ?? []), ...spec.permissions]
            })
        })
      } catch (error) {
        console.warn(
          `opencode-chief-of-staff: could not register built-in agents (${error instanceof Error ? error.message : String(error)}).`,
        )
      }
    }

    // The job of a child session this plugin started, from memory or from the task record.
    const jobOf = async (sessionID: string) => {
      if (!store) return undefined
      if (!jobs.has(sessionID)) {
        const found = await taskForSession(store, sessionID)
        const job: Job | undefined = found
          ? {
              parent: "",
              task: found.task,
              label: found.label ?? "",
              worktree: found.worktree,
              report: found.label?.startsWith("impl") || isPrLabel(found.label)
                ? store.file("reports", `${found.task}.md`)
                : reviewAxisOf(found.label)
                  ? store.file("reports", axisReportName(found.task, reviewAxisOf(found.label)!))
                  : undefined,
            }
          : undefined
        jobs.set(sessionID, job)
      }
      return jobs.get(sessionID)
    }

    // After a successful move, session.update denies edits outside the worktree. High-stakes
    // shell/edit is escalated to ask via permission.hook("evaluate"). Both fail soft when missing.
    if (cfg.worktrees && store) {
      await installHighStakesHook(ctx, async (sessionID) => {
        const job = await jobOf(sessionID)
        if (!job) return false
        const task = await loadTask(store, job.task)
        return task?.stakes === "high"
      })
    }

    // Tools belong on every instance that can see the home store. A child moved into a
    // worktree is served by the worktree instance, and pr-creator has to call task_pr there.
    // Routing stays on the home instance.
    if (store) {
      await ctx.tool.transform((editor) => {
        // Host tool typings require a schema input and a required context. These tools already
        // accept the runtime call; the assertion keeps registration behaviour unchanged.
        const registered: Record<string, RunningTool> = {}
        const add = <T extends RunningTool>(tool: T) => {
          registered[tool.name] = tool
          editor.add((cfg.narrate ? withActivity(tool) : tool) as unknown as Parameters<typeof editor.add>[0])
        }
        add(openTool(store, cfg))
        add(seamsTool(store))
        add(prototypeTool(store))
        add(bugLoopTool(store))
        if (cfg.briefs) {
          add(briefEnsureTool(store))
          add(briefResumeTool(store))
          add(briefCloseTool(store, cfg.closeRetro, briefWikiOf(cfg)))
          add(briefRetroTool(store))
          add(briefMigrateTool(store))
          add(briefDecideTool(store))
          add(briefGrillTool(store))
          if (cfg.spec) {
            add(specWriteTool(store, cfg))
            add(ticketDraftTool(store, cfg))
            add(ticketApproveTool(store, cfg))
          }
        }
        if (cfg.sizing) add(sizeTool(cfg, store))
        if (cfg.complexity) add(complexityTool(cfg, store))
        add(stakesTool(cfg, store))
        add(findingsTool(cfg, store))
        add(verifyTool(cfg, store))
        add(
          prTool(cfg, store, {
            ask: async ({ command, title, branch, base, sessionID, agent }) => {
              if (!sessionID?.startsWith("ses")) {
                throw new Error(
                  "task_pr needs an OpenCode session id to ask before pushing. Call it from a session, pass session, or bind the task first.",
                )
              }
              await ctx.permission.assert({
                sessionID,
                agent: agent || "chief",
                action: "shell",
                resources: [command],
                save: ["task_pr push"],
                metadata: {
                  reason: `task_pr will push ${branch} to origin and open a ${cfg.prDraft === true ? "draft " : ""}PR against ${base}: ${title}`,
                },
              })
            },
          }),
        )
        add(mapTool(cfg, store))
        if (cfg.worktrees) {
          add(worktreeTool(cfg, store))
          add(worktreeRemoveTool(cfg, store))
        }
        add(closeTool(cfg, store))
        if (cfg.status) add(statusTool(cfg, store))
        if (cfg.areas) add(indexTool(cfg, store))
        for (const warning of requiredToolWarnings(cfg, registered)) {
          if (requiredToolWarned.has(warning)) continue
          requiredToolWarned.add(warning)
          console.warn(`opencode-chief-of-staff: ${warning}`)
        }
      })
    }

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
  },
})

// Re-exported for the stub-host tests that drive init without a slash command.
export { formatInit, initAt, initHome }
export {
  briefHeadings,
  handoffNote,
  isReadOnlyLabel,
  stripWriteTools,
  trimLines,
  trimMessages,
  applyContextHandoff,
  WRITE_TOOLS,
} from "./policy/context.ts"
export {
  loadAreas,
  parseAreaFile,
  splitFrontMatter,
  areaMigrationInstruction,
  formatAreaIssues,
  ensureClone,
} from "./tools/areas.ts"
