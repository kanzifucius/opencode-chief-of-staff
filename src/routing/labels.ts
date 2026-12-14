import { parseDelegate, type Config, type DelegateEntry } from "../config/resolve.ts"
import { reviewAxisOf } from "../policy/review.ts"

// Class label at the start of a delegation's description -> tier.
export const ROUTES: Record<string, string> = {
  "lookup": "cheap",
  "size": "cheap",
  "map": "cheap",
  "gather": "wide",
  "gather/deep": "mid",
  "impl/low": "cheap",
  "impl/normal": "mid",
  "impl/high": "strong",
  "review": "strong",
  "escalate": "strong",
}

export type RouteInput = { agent: string; description?: string; prompt?: string; model?: string; sessionID?: string }

export type LabelResolution = {
  label: string | undefined
  task: string
  followUp: boolean
  corrected: string
  pass: RegExpExecArray | null
  mapped: DelegateEntry | undefined
  axis: ReturnType<typeof reviewAxisOf>
  builtin: boolean
  originalAgent: string
  kind: string
  work: boolean
  repair: boolean
  tier: string | undefined
  pinnedModel: string | undefined
  relabel: (to: string) => void
  applyMapped: (entry: DelegateEntry | undefined, asBuiltin: boolean) => void
}

export function labelHelp(cfg: Config, allow: readonly string[]) {
  const mapped = [...parseDelegate(cfg.delegate).keys()].map((key) => `[${key}]`)
  const pass = allow.length ? " [agent/<name>]" : ""
  const axes = cfg.reviewAxes ? " [review/standards] [review/spec]" : ""
  const impl = cfg.routing === "profile" ? " [impl]" : ""
  return `${[...Object.keys(ROUTES).map((k) => `[${k}]`), ...mapped].join(" ")}${impl}${axes}${pass}`
}

function unknownLabelMessage(cfg: Config, allow: readonly string[]) {
  return `Start the description with one class label: ${labelHelp(cfg, allow)}. [escalate] needs a sessionID. For a user agent, map a class label under delegate (agents.map), add the id to allowAgents (agents.allow), or enable discoverAgents (agents.discover).`
}

export function parseRouteLabel(description: string | undefined, sessionID: string | undefined) {
  const match = /^\[([a-z][a-z0-9/-]*)\](?:\s+([A-Za-z0-9][\w.-]*))?/.exec(description ?? "")
  return {
    label: match?.[1],
    task: match?.[2] ?? "",
    followUp: sessionID !== undefined,
  }
}

// Resolves the class label, the agent, and the tier. Throws the same refusals the router used to throw inline.
export function resolveRouteLabel(
  cfg: Config,
  input: RouteInput,
  allow: ReadonlySet<string>,
  delegates: Map<string, DelegateEntry>,
  parsed: ReturnType<typeof parseRouteLabel>,
  reject: (message: string) => Error,
): LabelResolution {
  let label = parsed.label
  const task = parsed.task
  const followUp = parsed.followUp
  let corrected = ""
  const relabel = (to: string) => {
    corrected = `${label} -> ${to}`
    input.description = input.description!.replace(`[${label}]`, `[${to}]`)
    label = to
  }
  const pass = label ? /^agent\/([a-z][\w-]*)$/.exec(label) : null
  let mapped: DelegateEntry | undefined = label ? delegates.get(label) : undefined
  const axis = reviewAxisOf(label)
  if (axis && !cfg.reviewAxes) throw reject(unknownLabelMessage(cfg, [...allow]))
  if (cfg.reviewAxes && label === "review")
    throw reject(
      `features.reviewAxes is on. Send [review/standards] ${task || "<id>"} and [review/spec] ${task || "<id>"} instead of [review].`,
    )
  const builtin =
    label !== undefined &&
    (label in ROUTES || Boolean(axis && cfg.reviewAxes) || (cfg.routing === "profile" && label === "impl"))
  if (label === undefined || (label === "escalate" && !followUp) || (!builtin && !mapped && !pass))
    throw reject(unknownLabelMessage(cfg, [...allow]))
  if (pass && !allow.has(pass[1]))
    throw reject(`Agent "${pass[1]}" is not allowlisted. Add it to allowAgents, enable discoverAgents, or map it under delegate.`)

  const originalAgent = input.agent
  let kind = label!.split("/")[0]
  let work = kind === "impl" || kind === "review"
  let repair = kind === "impl" || label === "escalate"
  let tier: string | undefined = builtin ? (axis ? ROUTES.review : ROUTES[label!]) : undefined
  let pinnedModel: string | undefined
  const applyMapped = (entry: DelegateEntry | undefined, asBuiltin: boolean) => {
    mapped = entry
    if (entry) {
      input.agent = entry.agent
      work = entry.work
      pinnedModel = entry.model
      tier = entry.tier ?? (asBuiltin ? ROUTES[label!] : undefined)
      if (!asBuiltin) {
        kind = "custom"
        repair = entry.work
      }
      return
    }
    input.agent = originalAgent
    pinnedModel = undefined
    if (asBuiltin) tier = ROUTES[label!]
  }
  if (pass) {
    input.agent = pass[1]
    work = true
    repair = true
    tier = undefined
    kind = "agent"
  } else if (mapped) {
    applyMapped(mapped, builtin)
  }

  return {
    get label() {
      return label
    },
    task,
    followUp,
    get corrected() {
      return corrected
    },
    pass,
    get mapped() {
      return mapped
    },
    axis,
    builtin,
    originalAgent,
    get kind() {
      return kind
    },
    get work() {
      return work
    },
    get repair() {
      return repair
    },
    get tier() {
      return tier
    },
    set tier(value: string | undefined) {
      tier = value
    },
    get pinnedModel() {
      return pinnedModel
    },
    relabel,
    applyMapped,
  }
}

export type ResolvedRoute = ReturnType<typeof resolveRouteLabel>
