import { Plugin } from "@opencode/plugin"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { agentSpecs } from "./agents.ts"
import { areaStartupWarnings, indexTool, loadAreas } from "./areas.ts"
import { closeCommand, closeOf, closeTool, type CloseChoice } from "./close.ts"
import { discoverableAgents, PACKAGE, parseDelegate, resolveConfig, stateDirOf } from "./config.ts"
import { applyContextHandoff, WRITE_TOOLS } from "./context.ts"
import { decideContinuation, exhaustReport } from "./continuation.ts"
import { formatSpend, sessionSpendFrom, upsertSessionSpend } from "./cost.ts"
import { awaitFormAnswer, type FormDef } from "./forms.ts"
import {
  certifyModel,
  formatModelRef,
  listedModelIndex,
  pickActualModel,
  sessionModelFrom,
  type ListedModel,
} from "./model-cert.ts"
import { formatInit, initAt, initCommand, initHome, SCOPE_FORM, scopeOf, type ScopeChoice } from "./init.ts"
import { PERMISSION_FORM, permissionChoiceOf } from "./init-permissions.ts"
import { mapTool } from "./maps.ts"
import { bugLoopTool } from "./bug.ts"
import { openTool, seamsTool } from "./open.ts"
import { specWriteTool } from "./spec.ts"
import { ticketApproveTool, ticketDraftTool } from "./tickets.ts"
import { prototypeTool } from "./prototype.ts"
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
  resolveTaskBrief,
  type CloseBriefChoice,
} from "./sessions.ts"
import { axisReportName, isReviewLabel, lastAssistantText, reviewAxisOf } from "./review.ts"
import { missingProfileModels, profileProviders } from "./profiles.ts"
import { agentWarnings, makeRouter, modelWarnings, tierProvidersPresent, REF, type Job } from "./routing.ts"
import { complexityTool, findingsTool, sizeTool, stakesTool } from "./sizing.ts"
import { exists, findHome, fromHome, openStore, real, resolveStateDir } from "./state.ts"
import { statusTool } from "./status.ts"
import { formatSeams, frontierRefusal, listTasks, loadTask, statusAfterRun, taskForSession, titleFromBrief, upsertTask } from "./tasks.ts"
import { applyWorktreeLock, installHighStakesHook } from "./lockdown.ts"
import { prTool } from "./pr.ts"
import { verifyTool } from "./verify.ts"
import { worktreeRemoveTool, worktreeTool, type Worktree } from "./worktrees.ts"

// `git push`, allowing for git's own options before the subcommand (git -C dir push), but not `git stash push`.
function editTarget(input: unknown) {
  if (!input || typeof input !== "object") return ""
  const row = input as Record<string, unknown>
  for (const key of ["path", "filePath", "file"]) {
    if (typeof row[key] === "string" && row[key]) return row[key] as string
  }
  return ""
}

function protectedChiefPath(store: { stateDir: string }, cfg: { wikiPath: string; areaRoot: string }, target: string) {
  const abs = target.replace(/\\/g, "/")
  const roots = [store.stateDir, cfg.wikiPath, cfg.areaRoot].map((root) => root.replace(/\\/g, "/").replace(/\/+$/, ""))
  return roots.some((root) => root && (abs === root || abs.startsWith(`${root}/`) || abs.includes(`/${root}/`)))
}

const PUSH = /(?:^|[\s;&|(])git(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+push(?:\s|$)/

type RunningTool = {
  name: string
  execute: (
    input: any,
    context?: any,
  ) => Promise<{ content?: string; metadata?: Record<string, unknown> }>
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
    if (cfg.init)
      await ctx.command.transform((editor) => {
        // delivery must match the slash/command invocation or the synthetic reply stays invisible.
        const say = async (sessionID: string, text: string, delivery?: "steer" | "queue") => {
          await ctx.session.synthetic({ sessionID, text, delivery })
        }
        const askForm = async (sessionID: string, form: FormDef) => {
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
              timeoutMs: formTimeoutMs,
              timedOutMessage: `Form timed out after ${Math.round(formTimeoutMs / 1000)}s with no answer`,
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
        })
        const close = closeCommand(store, cfg, say, async (sessionID, form): Promise<CloseChoice> => {
          const result = await askForm(sessionID, form)
          if (result.kind === "cancelled") return "cancel"
          return closeOf(result.answer as { task?: unknown; outcome?: unknown; force?: unknown })
        })
        const closeBrief = closeBriefCommand(store, say, async (sessionID, form): Promise<CloseBriefChoice> => {
          const result = await askForm(sessionID, form)
          if (result.kind === "cancelled") return "cancel"
          return closeBriefOf(result.answer as { brief?: unknown; force?: unknown })
        }, cfg.closeRetro)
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
              report: found.label?.startsWith("impl")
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

    if (store && atHome) {
      await ctx.tool.transform((editor) => {
        // Host tool typings require a schema input and a required context. These tools already
        // accept the runtime call; the assertion keeps registration behaviour unchanged.
        const add = <T extends RunningTool>(tool: T) =>
          editor.add((cfg.narrate ? withActivity(tool) : tool) as unknown as Parameters<typeof editor.add>[0])
        add(openTool(store, cfg))
        add(seamsTool(store))
        add(prototypeTool(store))
        add(bugLoopTool(store))
        if (cfg.briefs) {
          add(briefEnsureTool(store))
          add(briefResumeTool(store))
          add(briefCloseTool(store, cfg.closeRetro))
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
            ask: async ({ command, title, branch, base }) => {
              await ctx.permission.assert({
                sessionID: "chief",
                agent: "chief",
                action: "shell",
                resources: [command],
                save: ["task_pr push"],
                metadata: {
                  reason: `task_pr will push ${branch} to origin and open a draft PR against ${base}: ${title}`,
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
      })

      // A new child's first prompt carries the reference the router put there. This runs before the child's first
      // model request, so a child moved here starts with its worktree's AGENTS.md and skills.
      await ctx.session.hook("prompt", async (event) => {
        const ref = REF.exec(JSON.stringify(event.prompt))?.[1]
        const job = ref ? pending.get(ref) : undefined
        if (!ref || !job) return
        pending.delete(ref)
        let dir = here
        let error: string | undefined
        if (job.worktree) {
          error = await ctx.session.move({ sessionID: event.sessionID, directory: job.worktree }).then(() => undefined, (e) => String(e))
          const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
          if (info) dir = await real(info.location.directory)
        }
        jobs.set(event.sessionID, error ? { ...job, moveError: error } : job)
        let locked: "locked" | "missing" | "skipped" | undefined
        if (!error && job.worktree) {
          const record = await store.load<Worktree>("worktrees", job.task).catch(() => undefined)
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
          status: isReviewLabel(job.label) ? "in-review" : "running",
          label: job.label,
          worktree: job.worktree,
          session: event.sessionID,
          title: await titleFromBrief(store, job.task),
        })
      })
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

    await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool === "shell" && PUSH.test(String((event.input as { command?: unknown }).command ?? ""))) {
        const command = String((event.input as { command?: unknown }).command ?? "")
        if (cfg.push === "deny")
          throw new Error("Pushing is left to the user. Say which branch is ready to push instead.")
        if (cfg.push === "ask") {
          await ctx.permission.assert({
            sessionID: event.sessionID,
            agent: event.agent,
            action: "shell",
            resources: [command],
            save: ["git push *"],
            metadata: { reason: "Pushing leaves the machine. Approve only if this branch should go to the remote." },
            source: { type: "tool", messageID: event.messageID, id: event.id },
          })
        }
      }
      if (cfg.worktrees) {
        // A child bound to a worktree does nothing anywhere else: not before it is moved, and not if it moves away.
        const job = await jobOf(event.sessionID)
        if (job?.worktree && job.worktree !== here && event.tool !== "opencode_session_move")
          throw new Error(`This session must work in ${job.worktree}, not ${here}. Call opencode_session_move with that directory, then continue.`)
        if (atHome && event.tool === "opencode_worktree_create")
          throw new Error("From the home repo this tool makes a worktree of the home repo itself. For a sub-repo, call task_worktree with the task id and the sub-repo.")
      }
      if (route && event.tool === "subagent") await route(event)
      // Self-impl is a chief product edit, not a delegation. Refuse it while that task's blocker is open.
      if (store && cfg.frontier && event.agent === "chief" && (WRITE_TOOLS as readonly string[]).includes(event.tool)) {
        const target = editTarget(event.input)
        if (target && !protectedChiefPath(store, cfg, target)) {
          const files = await listTasks(store)
          const abs = target.replace(/\\/g, "/")
          const hit = files.find((file) => {
            const tree = file.worktree?.replace(/\\/g, "/").replace(/\/+$/, "")
            if (!tree) return false
            return abs === tree || abs.startsWith(`${tree}/`)
          })
          // A path inside a worktree belongs to that task. A home product edit is refused while any open task is still waiting.
          const waitingIds = hit ? [hit.task] : files.filter((file) => file.status !== "done").map((file) => file.task)
          for (const id of waitingIds) {
            const blocked = await frontierRefusal(store, id)
            if (blocked) throw new Error(blocked)
          }
        }
      }
    })

    if (activity)
      await ctx.tool.hook("execute.after", async (event) => {
        if (event.tool !== "subagent" || event.status !== "completed") return
        const lines = activity.get(event.id)
        if (!lines?.length) return
        const result = event.result as { content?: unknown; metadata?: Record<string, unknown> }
        const text = lines.map((line) => `Chief of staff: ${line}`).join("\n")
        result.metadata = { ...result.metadata, title: lines.at(-1), activity: [...lines] }
        if (typeof result.content === "string") result.content = `${text}\n\n${result.content}`
        else if (Array.isArray(result.content)) result.content = [{ type: "text", text }, ...result.content]
        activity.delete(event.id)
      })

    // When a child finishes, record where it actually ran and whether it left its report.
    // When continuation is on, steer a still-open bound task (or mark needs-decision after the retry cap).
    if (store)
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
          const axis = reviewAxisOf(job.label)
          const axisDone = Boolean(axis && cfg.reviewAxes && !mismatch)
          const standardsDone = axis === "standards" ? axisDone || task?.reviewStandards === "finished" : task?.reviewStandards === "finished"
          const specDone = axis === "spec" ? axisDone || task?.reviewSpec === "finished" : task?.reviewSpec === "finished"
          const finishingReview =
            (job.label === "review" && !mismatch) || (axisDone && Boolean(standardsDone) && Boolean(specDone))
          const text = await readFile(store.file("reports", `${job.task}.md`), "utf8").catch(() => "")
          const claimed = /\bstatus\s*:\s*(done|blocked|needs-decision)\b/i.exec(text)?.[1]?.toLowerCase()
          status = statusAfterRun(task, claimed, job.label, finishingReview, cfg.routing === "profile")
          // Host session cost (Session.Info.cost / tokens). Skip quietly when the host does not expose it.
          const info = await ctx.session.get({ sessionID: event.sessionID }).catch(() => undefined)
          const sessionSpend = sessionSpendFrom(info)
          const spend = sessionSpend
            ? upsertSessionSpend(task?.spend, event.sessionID, sessionSpend)
            : undefined
          if (activity && job.call && activity.has(job.call) && spend)
            activity.get(job.call)!.push(`Spend for ${job.task}: ${formatSpend(spend)}.`)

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
          await upsertTask(store, job.task, {
            status,
            session: event.sessionID,
            ...(stored ? { worktree: stored } : {}),
            ...(axis === "standards" && axisDone ? { reviewStandards: "finished" as const } : {}),
            ...(axis === "spec" && axisDone ? { reviewSpec: "finished" as const } : {}),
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
            const existing = await readFile(reportPath, "utf8").catch(() => "")
            if (!/\bstatus\s*:\s*(done|blocked|needs-decision)\b/i.test(existing)) {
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

    // Outgoing model requests for bound children: inject the brief excerpt, strip write tools for
    // review/scout, and trim oversized assistant text / tool results. Changes the request only.
    if (store)
      await ctx.session.hook("context", async (event) => {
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
        })
      })

    // Live capture: remember the model OpenCode resolves for a bound child's primary request.
    // Default on. A missing hook warns once and leaves certification on messages and the session model.
    if (store && cfg.liveCapture) {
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
} from "./context.ts"
export {
  loadAreas,
  parseAreaFile,
  splitFrontMatter,
  areaMigrationInstruction,
  formatAreaIssues,
  ensureClone,
} from "./areas.ts"
