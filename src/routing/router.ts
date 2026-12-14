import { builtinAgentIds, DEFAULTS, parseDelegate, type Config } from "../config/resolve.ts"
import type { Store } from "../store/paths.ts"
import { upsertTask } from "../store/tasks.ts"
import { applyRouteGates } from "./gates.ts"
import { parseRouteLabel, resolveRouteLabel, type RouteInput } from "./labels.ts"
import { availableSample, findListedModel, selectRouteModel, type Listed } from "./model.ts"
import { handoffNotes } from "./notes.ts"

export { ROUTES } from "./labels.ts"
export { availableSample, findListedModel, pickerRef, titleWithAgent, titleWithModel } from "./model.ts"

type Input = RouteInput

function editDistance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 3
  let prev = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      next[j] = Math.min(next[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    prev = next
  }
  return prev[b.length]
}

function nearest(id: string, known: readonly string[]) {
  let best = ""
  let score = 3
  for (const candidate of known) {
    if (candidate === id) continue
    const distance = editDistance(candidate, id)
    if (distance > 0 && distance < score) {
      best = candidate
      score = distance
    }
  }
  return score <= 2 ? best : ""
}

/** Built-in routing tiers that must have at least one live model when models.strictTiers is refuse. */
export const REQUIRED_TIERS = new Set(["cheap", "wide", "mid", "strong"])

export type ModelWarningResult = {
  warnings: string[]
  /** Tier names whose configured list has no live model (empty live list is excluded). */
  emptyTiers: string[]
  /** Required tiers (cheap/wide/mid/strong) with no live model — used by models.strictTiers refuse. */
  emptyRequiredTiers: string[]
}

/** True when the live list includes at least one provider referenced by a required tier entry. */
export function tierProvidersPresent(cfg: Config, listed: readonly Listed[]) {
  const needed = new Set<string>()
  for (const [tier, refs] of Object.entries(cfg.tiers)) {
    if (!REQUIRED_TIERS.has(tier) || !refs?.length) continue
    for (const ref of refs) {
      const id = ref.split("#")[0]
      const slash = id.indexOf("/")
      if (slash > 0) needed.add(id.slice(0, slash))
    }
  }
  if (!needed.size) return true
  const have = new Set(listed.map((model) => model.providerID).filter(Boolean))
  return [...needed].some((provider) => have.has(provider))
}

// Names in the tier lists that are not in the live model list. Default fallbacks that are
// simply absent stay quiet; a missing first choice, a user-set name, or a near miss is a warning.
// Messages always say what was looked up and sample what the live list actually contained.
export function modelWarnings(cfg: Config, listed: readonly Listed[]): ModelWarningResult {
  const ids = [
    ...new Set(
      listed.flatMap((model) => {
        const picker = `${model.providerID}/${model.id}`
        const underlying = model.modelID && String(model.modelID).trim()
        return underlying && `${model.providerID}/${underlying}` !== picker
          ? [picker, `${model.providerID}/${underlying}`]
          : [picker]
      }),
    ),
  ].sort()
  const sample = availableSample(ids)
  const warnings: string[] = []
  const emptyTiers: string[] = []
  if (!listed.length) {
    warnings.push(
      `Could not validate tier models: the live model list is empty (looked up provider/id and provider/id#variant from models.tiers).`,
    )
    return { warnings, emptyTiers, emptyRequiredTiers: [] }
  }
  for (const [tier, refs] of Object.entries(cfg.tiers)) {
    if (!refs?.length) continue
    const userSet = (DEFAULTS.tiers[tier] ?? []).join("\0") !== refs.join("\0")
    const missing: string[] = []
    const nearFor = new Map<string, string>()
    let available = 0
    for (const ref of refs) {
      const [id, variant] = ref.split("#")
      const found = findListedModel(listed, id)
      if (!found) {
        missing.push(ref)
        const near = nearest(id, ids)
        if (near) nearFor.set(ref, near)
        continue
      }
      available++
      if (variant !== undefined && !(found.variants ?? []).some((item) => item.id === variant) && (userSet || ref === refs[0])) {
        const have = (found.variants ?? []).map((item) => item.id)
        warnings.push(
          `Tier "${tier}": looked up "${ref}"; ${found.providerID}/${found.id} has no variant "${variant}"${have.length ? ` (available variants: ${have.join(", ")})` : " (no variants listed)"}.`,
        )
      }
    }
    const missLine = (ref: string, extra = "") => {
      const near = nearFor.get(ref)
      const hint = near ? ` Did you mean ${near}?` : ""
      return `Tier "${tier}": looked up "${ref}"; not in the live model list (${listed.length} models; available: ${sample}).${hint}${extra}`
    }
    if (available === 0) {
      emptyTiers.push(tier)
      for (const ref of missing) warnings.push(missLine(ref))
      if (!missing.length) {
        warnings.push(
          `Tier "${tier}": none of the configured models are in the live model list (looked up: ${refs.join(", ")}; available: ${sample}).`,
        )
      }
      continue
    }
    // Near misses always warn (typo signal). User-set lists warn on every other miss.
    // Default lists stay quiet for absent fallbacks; only the missing first choice is noted.
    for (const ref of missing) {
      if (nearFor.has(ref)) warnings.push(missLine(ref))
    }
    const quiet = missing.filter((ref) => !nearFor.has(ref))
    if (userSet) {
      for (const ref of quiet) warnings.push(missLine(ref))
    } else if (quiet.includes(refs[0])) {
      warnings.push(
        `Tier "${tier}": looked up "${refs[0]}"; not in the live model list. The first available model in that tier will be used (available: ${sample}).`,
      )
    }
  }
  const emptyRequiredTiers = emptyTiers.filter((tier) => REQUIRED_TIERS.has(tier))
  return { warnings, emptyTiers, emptyRequiredTiers }
}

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
    // Drop any model the caller passed. Built-in / mapped tiers set one below; pass-through leaves the agent model.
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
        : cfg.routing === "profile" && choice.pickedModel
          ? `on profile ${choice.profileUsed || cfg.profile} (${choice.pickedModel})`
          : choice.pickedModel && choice.tier
            ? `on ${choice.tier} (${choice.pickedModel})`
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
