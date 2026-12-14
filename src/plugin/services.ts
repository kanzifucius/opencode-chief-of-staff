import type { Plugin } from "@opencode/plugin"
import { areaStartupWarnings, loadAreas } from "../tools/areas.ts"
import { discoverableAgents, parseDelegate, resolveConfig, stateDirOf } from "../config/resolve.ts"
import { runForSession } from "../store/runs.ts"
import { reviewAxisOf } from "../policy/review.ts"
import { missingProfileModels, profileProviders } from "../routing/profiles.ts"
import { agentWarnings, type Job } from "../routing/router.ts"
import { findHome, openStore, resolveStateDir } from "../store/paths.ts"
import { FLAT_LAYOUT_MESSAGE, flatLayoutPresent, reportPath } from "../store/layout.ts"
import { isPrLabel, taskForSession } from "../store/tasks.ts"

type Context = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]
export type Services = Awaited<ReturnType<typeof createServices>>

// Each setup owns its maps. Only the files behind store are shared between instances.
export async function createServices(ctx: Context) {
  const base = resolveConfig(ctx.options)
  // A session moved into a sub-repo worktree is served by a second instance of this plugin, located there.
  // Both instances register the agents and the guards; only the one in the home repo routes delegations.
  const { here, home } = await findHome(ctx.location.directory, base)
  const stateDir = home ? await resolveStateDir(home, base) : stateDirOf(base)
  const cfg = { ...base, stateDir }
  const atHome = home === here
  const store = home ? openStore(home, stateDir, cfg.historyDays) : undefined
  if (store && (await flatLayoutPresent(store))) console.warn(`opencode-chief-of-staff: ${stateDir}/ ${FLAT_LAYOUT_MESSAGE}`)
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
      // Warn or refuse on the profile models. An empty list, or a list with none of the
      // profile providers, stays a warning.
      const profileReady = [...profileProviders(cfg)].some((provider) =>
        listed.some((model: { providerID?: string }) => model.providerID === provider),
      )
      const missingProfiles = missingProfileModels(cfg, listed)
      if (!listed.length) {
        modelNotes = ["Could not validate profile models: the live model list is empty."]
      } else if (!profileReady) {
        modelNotes = [
          `Profile providers are not in the live model list yet, so models.strictTiers did not refuse (available providers: ${listedProviders}). Define the github-copilot tier aliases.`,
        ]
      } else if (missingProfiles.length) {
        modelNotes = [
          `These profile models are not live: ${missingProfiles.join(", ")}. Define the github-copilot tier aliases, or change models.profiles.`,
        ]
      }
      if (
        cfg.strictTiers === "refuse" &&
        listed.length > 0 &&
        profileReady &&
        missingProfiles.length > 0
      ) {
        throw new Error(
          `models.strictTiers is refuse and these profile models are not live: ${missingProfiles.join(", ")}. Define the github-copilot tier aliases, or change models.profiles. Set models.strictTiers to off to warn instead.`,
        )
      }
    } catch (error) {
      if (cfg.strictTiers === "refuse" && error instanceof Error && error.message.includes("models.strictTiers is refuse"))
        throw error
      modelNotes = [`Could not read the model list (${error instanceof Error ? error.message : String(error)}), so profile models were not checked.`]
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
  // Older sessions predate run records and still use the task snapshot.
  const jobOf = async (sessionID: string) => {
    if (!store) return undefined
    if (!jobs.get(sessionID)) {
      const run = await runForSession(store, sessionID)
      if (run) {
        jobs.set(sessionID, run)
        return run
      }
      const found = await taskForSession(store, sessionID)
      const job: Job | undefined = found
        ? {
            parent: "",
            task: found.task,
            label: found.label ?? "",
            worktree: found.worktree,
            report: found.label?.startsWith("impl") || isPrLabel(found.label)
              ? await reportPath(store, found.task)
              : reviewAxisOf(found.label)
                ? await reportPath(store, found.task, `-${reviewAxisOf(found.label)}`)
                : undefined,
          }
        : undefined
      jobs.set(sessionID, job)
    }
    return jobs.get(sessionID)
  }

  return {
    ctx, cfg, here, store, atHome, custom, areaIssues, modelNotes, agentNotes,
    pending, jobs, continuationSteers, liveModels, activity, jobOf,
  }
}
