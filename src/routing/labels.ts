import { parseDelegate, type Config, type DelegateEntry } from "../config/resolve.ts"
import { reviewAxisOf } from "../policy/review.ts"
import { parseTaskId, type TaskId } from "../store/identifiers.ts"

// Built-in class labels at the start of a delegation's description.
export const BUILTIN_LABELS = new Set(["lookup", "map", "impl", "review", "escalate"])

// Older implement labels. They are still accepted and rewritten to [impl], but no longer advertised.
export const LEGACY_IMPL_LABELS = new Set(["impl/low", "impl/normal", "impl/high"])

export type RouteInput = { agent: string; description?: string; prompt?: string; model?: string; sessionID?: string }

export type LabelResolution = {
  label: string | undefined
  task: TaskId | ""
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
  pinnedModel: string | undefined
  relabel: (to: string) => void
  applyMapped: (entry: DelegateEntry | undefined, asBuiltin: boolean) => void
}

export function labelHelp(cfg: Config, allow: readonly string[]) {
  const mapped = [...parseDelegate(cfg.delegate).keys()].map((key) => `[${key}]`)
  const pass = allow.length ? " [agent/<name>]" : ""
  const axes = " [review/standards] [review/spec]"
  return `${[...[...BUILTIN_LABELS].map((k) => `[${k}]`), ...mapped].join(" ")}${axes}${pass}`
}

function unknownLabelMessage(cfg: Config, allow: readonly string[]) {
  return `Start the description with one class label: ${labelHelp(cfg, allow)}. [escalate] needs a sessionID. For a user agent, map a class label under agents.map, add the id to agents.allow, or enable agents.discover.`
}

export function parseRouteLabel(description: string | undefined, sessionID: string | undefined) {
  const match = /^\[([a-z][a-z0-9/-]*)\](?:\s+([A-Za-z0-9][\w.-]*))?/.exec(description ?? "")
  return {
    label: match?.[1],
    task: parseTaskId(match?.[2]) ?? ("" as const),
    followUp: sessionID !== undefined,
  }
}

// Resolves the class label and the agent. Throws the same refusals the router used to throw inline.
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
  if (label === "review")
    throw reject(
      `[review] is refused. Send [review/standards] ${task || "<id>"} and [review/spec] ${task || "<id>"} instead of [review].`,
    )
  const builtin =
    label !== undefined &&
    (BUILTIN_LABELS.has(label) || LEGACY_IMPL_LABELS.has(label) || Boolean(axis))
  if (label === undefined || (label === "escalate" && !followUp) || (!builtin && !mapped && !pass))
    throw reject(unknownLabelMessage(cfg, [...allow]))
  if (pass && !allow.has(pass[1]))
    throw reject(`Agent "${pass[1]}" is not allowlisted. Add it to agents.allow, enable agents.discover, or map it under agents.map.`)

  const originalAgent = input.agent
  let kind = label!.split("/")[0]
  let work = kind === "impl" || kind === "review"
  let repair = kind === "impl" || label === "escalate"
  let pinnedModel: string | undefined
  const applyMapped = (entry: DelegateEntry | undefined, asBuiltin: boolean) => {
    mapped = entry
    if (entry) {
      input.agent = entry.agent
      work = entry.work
      pinnedModel = entry.model
      if (!asBuiltin) {
        kind = "custom"
        repair = entry.work
      }
      return
    }
    input.agent = originalAgent
    pinnedModel = undefined
  }
  if (pass) {
    input.agent = pass[1]
    work = true
    repair = true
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
    get pinnedModel() {
      return pinnedModel
    },
    relabel,
    applyMapped,
  }
}

export type ResolvedRoute = ReturnType<typeof resolveRouteLabel>
