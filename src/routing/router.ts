import { builtinAgentIds, parseDelegate, type Config } from "../config/resolve.ts"
import type { Store } from "../store/paths.ts"
import { type RouteInput } from "./labels.ts"
import { parseDelegationId, type DelegationId } from "../store/identifiers.ts"
import { availableSample, type Listed } from "./model.ts"
import { makeDelegateTask, type Job, type RouterCustoms } from "../application/delegate.ts"
export type { Job, RouterCustoms } from "../application/delegate.ts"

export { ROUTES } from "./labels.ts"
export { availableSample, findListedModel, pickerRef, titleWithAgent, titleWithModel } from "./model.ts"

type Input = RouteInput

// Delegate targets and explicit allowlist ids that are absent from the live agent list.
// Soft only: warn once at startup (and on the first narrated route). Does not refuse the route.
// Comparison is case-insensitive so a casing mismatch does not false-positive; the configured id is still used at route time.
export function agentWarnings(cfg: Config, listed: readonly { id: string }[]) {
  const known = new Map<string, string>()
  for (const agent of listed) {
    if (!agent?.id) continue
    known.set(agent.id.toLowerCase(), agent.id)
  }
  const listedIds = [...known.values()].sort()
  const sample = availableSample(listedIds)
  const warnings: string[] = []
  const seen = new Set<string>()
  const builtins = builtinAgentIds()
  const check = (id: string, kind: "Mapped" | "Allowlisted") => {
    if (!id || seen.has(id)) return
    seen.add(id)
    if (builtins.has(id)) return
    if (known.has(id.toLowerCase())) return
    warnings.push(
      `${kind} agent "${id}" is not in the agent list (looked up id "${id}"; ${listedIds.length} agents; available: ${sample}). Check the id under .opencode/agents/ or opencode.jsonc.`,
    )
  }
  for (const entry of parseDelegate(cfg.delegate).values()) check(entry.agent, "Mapped")
  for (const id of cfg.allowAgents) check(id, "Allowlisted")
  return warnings
}

type Call = { sessionID: string; id?: string; input: unknown }

export const REF = /Ref: (cos-[0-9a-f]{8})/

export function makeRouter(
  cfg: Config,
  store: Store,
  models: () => Promise<readonly Listed[]>,
  pending: Map<string, Job>,
  activity?: Map<string, string[]>,
  warnings: readonly string[] = [],
  customs: RouterCustoms = { allow: [] },
  sessionModel?: (sessionID: string) => Promise<string | undefined>,
) {
  const delegate = makeDelegateTask(cfg, store, models, customs, sessionModel)
  let told = false

  // Runs before every `subagent` call in the home repo. Rejects by throwing; otherwise rewrites the call.
  return async (event: Call) => {
    const delegation = parseDelegationId(event.id)
    const { input, route, choice, tracking, notes } = await delegate({ ...event, input: event.input as Input })
    if (!told && warnings.length) {
      told = true
      remember(activity, delegation, warnings.join(" "))
    }
    if (route) {
      if (tracking) pending.set(tracking.ref, tracking.job)
      const { task, label } = route
      input.prompt = (input.prompt ?? "") + notes.map((note) => `\n\n${note}`).join("")
      const noteParts = [
        route.corrected && `Corrected ${route.corrected}.`,
        choice.raised && `Raised ${choice.raised}.`,
        choice.independence && `${choice.independence}.`,
        choice.chiefMismatch,
      ].filter(Boolean)
      const correctedNote = noteParts.length ? ` ${noteParts.join(" ")}` : ""
      const namedTask = task && (/^(size|gather|impl|review|map)/.test(String(label)) || String(label).startsWith("agent/") || Boolean(route.mapped))
        ? ` ${task}`
        : ""
      const via = route.pinnedModel && choice.pickedModel
        ? `on pinned model (${choice.pickedModel})`
        : choice.pickedModel
          ? `on profile ${choice.profileUsed || cfg.profile} (${choice.pickedModel})`
          : "on its agent model"
      const agentTag = choice.routeKind ? ` (${choice.routeKind})` : ""
      remember(activity, delegation, `Routed [${label}]${namedTask} via ${input.agent}${agentTag} ${via}.${correctedNote}`)
    } else {
      remember(activity, delegation, `Continued ${input.agent} on its current model.`)
    }
    event.input = input
  }
}

function remember(activity: Map<string, string[]> | undefined, id: DelegationId | undefined, line: string) {
  if (!activity || !id) return
  const lines = activity.get(id) ?? []
  lines.push(line)
  activity.set(id, lines)
}
