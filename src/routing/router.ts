import { builtinAgentIds, parseDelegate, type Config } from "../config/resolve.ts"
import type { Store } from "../store/paths.ts"
import { upsertTask } from "../store/tasks.ts"
import { applyRouteGates } from "./gates.ts"
import { parseRouteLabel, resolveRouteLabel, type RouteInput } from "./labels.ts"
import { availableSample, selectRouteModel, type Listed } from "./model.ts"
import { handoffNotes } from "./notes.ts"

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

// What the plugin knows about a child session it started: enough to move it and to check it afterwards.
// `call` is the parent tool call, so the narration of this child can be attached to that result.
export type Job = {
  parent: string
  task: string
  label: string
  worktree?: string
  report?: string
  call?: string
  // Set when this instance tried to move the child and the move failed. Not written to a file.
  moveError?: string
}
export const REF = /Ref: (cos-[0-9a-f]{8})/

export type RouterCustoms = {
  // Allowlisted ids for `[agent/<name>]`. Mapped agents are always accepted from config.
  allow: readonly string[]
}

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
  const strong = new Map<string, number>()
  const delegates = parseDelegate(cfg.delegate)
  const allow = new Set([...cfg.allowAgents, ...customs.allow])
  let told = false
  let chiefUnread = false

  // Runs before every `subagent` call in the home repo. Rejects by throwing; otherwise rewrites the call.
  return async (event: Call) => {
    const input: Input = { ...(event.input as Input) }
    const parsed = parseRouteLabel(input.description, input.sessionID)
    const reject = (message: string) => new Error(message)
    // Drop any model the caller passed. Built-in and mapped profile roles set one below; pass-through leaves the agent model.
    delete input.model
    // New delegations need a label. A follow-up may omit it to keep the child's model.
    if (parsed.label !== undefined || !parsed.followUp) {
      const route = resolveRouteLabel(cfg, input, allow, delegates, parsed, reject)
      const gate = await applyRouteGates(cfg, store, input, route, delegates, reject)
      const handoff = await handoffNotes(cfg, store, input, route, gate, event.sessionID, event.id, reject)
      const choice = await selectRouteModel(
        cfg,
        store,
        input,
        route,
        gate,
        models,
        strong,
        event.sessionID,
        sessionModel,
        chiefUnread,
        reject,
      )
      chiefUnread = choice.chiefUnread
      if (handoff.track) pending.set(handoff.track.ref, handoff.track.job)
      input.prompt = (input.prompt ?? "") + handoff.notes.map((note) => `\n\n${note}`).join("")
      const noteParts = [
        route.corrected && `Corrected ${route.corrected}.`,
        choice.raised && `Raised ${choice.raised}.`,
        choice.independence && `${choice.independence}.`,
        choice.chiefMismatch,
      ].filter(Boolean)
      const correctedNote = noteParts.length ? ` ${noteParts.join(" ")}` : ""
      const routeNote = [route.corrected, choice.raised, choice.independence].filter(Boolean).join("; ")
      const task = route.task
      const kind = route.kind
      const label = route.label
      if (task && kind !== "map") {
        await upsertTask(store, task, {
          ...(choice.tier ? { tier: choice.tier } : {}),
          ...(choice.pickedModel ? { model: choice.pickedModel } : {}),
          agent: input.agent,
          corrected: routeNote || undefined,
          ...(handoff.phaseRecord ? { phase: handoff.phaseRecord } : {}),
        })
      }
      const namedTask = task && (/^(size|gather|impl|review|map)/.test(String(label)) || String(label).startsWith("agent/") || Boolean(route.mapped))
        ? ` ${task}`
        : ""
      if (!told && warnings.length) {
        told = true
        remember(activity, event.id, warnings.join(" "))
      }
      const via = route.pinnedModel && choice.pickedModel
        ? `on pinned model (${choice.pickedModel})`
        : choice.pickedModel
          ? `on profile ${choice.profileUsed || cfg.profile} (${choice.pickedModel})`
          : "on its agent model"
      const agentTag = choice.routeKind ? ` (${choice.routeKind})` : ""
      remember(activity, event.id, `Routed [${label}]${namedTask} via ${input.agent}${agentTag} ${via}.${correctedNote}`)
    } else {
      if (!told && warnings.length) {
        told = true
        remember(activity, event.id, warnings.join(" "))
      }
      remember(activity, event.id, `Continued ${input.agent} on its current model.`)
    }
    event.input = input
  }
}

function remember(activity: Map<string, string[]> | undefined, id: string | undefined, line: string) {
  if (!activity || !id) return
  const lines = activity.get(id) ?? []
  lines.push(line)
  activity.set(id, lines)
}
