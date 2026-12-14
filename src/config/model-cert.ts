// Certify the model a child session actually used against what the router requested.
// Requested comes from the task record; actual from the host session, messages, or a live resolve hook.

export type ModelRefParts = {
  providerID: string
  id: string
  variant?: string
}

export type ModelMatch = "match" | "mismatch" | "unknown"

export type ModelCert = {
  requested?: string
  actual?: string
  /** Underlying provider model id when the picker id is an alias (Model.Info.modelID). */
  resolved?: string
  match: ModelMatch
}

export type ListedModel = {
  providerID: string
  id: string
  modelID?: string
  variants?: readonly { id: string }[]
}

export type StrictActual = "off" | "flag" | "refuse"

/** Parse `provider/id` or `provider/id#variant` into parts. */
export function parseModelRef(raw: string | undefined): ModelRefParts | undefined {
  if (!raw) return undefined
  const text = String(raw).trim()
  if (!text) return undefined
  const providerEnd = text.indexOf("/")
  if (providerEnd <= 0) return undefined
  const providerID = text.slice(0, providerEnd)
  const rest = text.slice(providerEnd + 1)
  if (!rest || providerID.includes("#")) return undefined
  const hash = rest.indexOf("#")
  const id = hash === -1 ? rest : rest.slice(0, hash)
  const variant = hash === -1 ? undefined : rest.slice(hash + 1)
  if (!id || (variant !== undefined && !variant)) return undefined
  return variant ? { providerID, id, variant } : { providerID, id }
}

/** Format a Model.Ref-like value as `provider/id` or `provider/id#variant`. */
export function formatModelRef(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === "string") {
    const parsed = parseModelRef(raw)
    return parsed ? formatParts(parsed) : raw.trim() || undefined
  }
  if (typeof raw !== "object") return undefined
  const body = raw as Record<string, unknown>
  const providerID = typeof body.providerID === "string" ? body.providerID.trim() : ""
  const id = typeof body.id === "string" ? body.id.trim() : typeof body.modelID === "string" ? body.modelID.trim() : ""
  if (!providerID || !id) return undefined
  const variant = typeof body.variant === "string" && body.variant.trim() ? body.variant.trim() : undefined
  return formatParts({ providerID, id, variant })
}

function formatParts(parts: ModelRefParts) {
  return parts.variant ? `${parts.providerID}/${parts.id}#${parts.variant}` : `${parts.providerID}/${parts.id}`
}

/** Build providerID/id → listed model for alias resolution. */
export function listedModelIndex(listed: readonly ListedModel[]) {
  const map = new Map<string, ListedModel>()
  for (const model of listed) {
    if (!model?.providerID || !model?.id) continue
    map.set(`${model.providerID}/${model.id}`, model)
  }
  return map
}

/**
 * Resolve a picker ref to the underlying model id when Model.Info.modelID differs from id.
 * Returns `provider/modelID` (variant preserved when present).
 */
export function resolveUnderlying(ref: string | undefined, listed: Map<string, ListedModel>): string | undefined {
  const parts = parseModelRef(ref)
  if (!parts) return undefined
  const info = listed.get(`${parts.providerID}/${parts.id}`)
  const modelID = info?.modelID && String(info.modelID).trim() ? String(info.modelID).trim() : parts.id
  return formatParts({ providerID: parts.providerID, id: modelID, variant: parts.variant })
}

/**
 * Comparison core for false-positive-safe matching: provider + underlying id, lower-cased.
 * Variant is compared only when both sides declare one.
 * Looks up by picker id first, then by underlying modelID so alias ↔ real-id pairs match.
 */
export function certCore(ref: string | undefined, listed?: Map<string, ListedModel>): string | undefined {
  const parts = parseModelRef(ref)
  if (!parts) return undefined
  let info = listed?.get(`${parts.providerID}/${parts.id}`)
  if (!info && listed) {
    for (const model of listed.values()) {
      const underlying = model.modelID && String(model.modelID).trim()
      if (model.providerID === parts.providerID && underlying && underlying === parts.id) {
        info = model
        break
      }
    }
  }
  const modelID = info?.modelID && String(info.modelID).trim() ? String(info.modelID).trim() : parts.id
  return `${parts.providerID}/${modelID}`.toLowerCase()
}

export function compareModels(
  requested: string | undefined,
  actual: string | undefined,
  listed?: Map<string, ListedModel>,
): ModelMatch {
  // Without a live list, alias → underlying normalisation is impossible; stay unknown so
  // models.strictActual refuse does not false-positive on picker id vs modelID.
  if (!listed || listed.size === 0) return "unknown"
  const left = certCore(requested, listed)
  const right = certCore(actual, listed)
  if (!left || !right) return "unknown"
  if (left !== right) return "mismatch"
  const leftVar = parseModelRef(requested)?.variant?.toLowerCase()
  const rightVar = parseModelRef(actual)?.variant?.toLowerCase()
  if (leftVar && rightVar && leftVar !== rightVar) return "mismatch"
  return "match"
}

/** Read the selected model from a session.get / Session.Info payload. */
export function sessionModelFrom(info: unknown): string | undefined {
  if (!info || typeof info !== "object") return undefined
  const root = info as Record<string, unknown>
  const body = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : root
  return formatModelRef(body.model)
}

/**
 * Prefer the last primary assistant message's model; ignore compaction/title helpers.
 * `messages` may be Session.Message.Info[] or `{ info, parts }[]` from session.context.
 */
export function actualFromMessages(messages: unknown): string | undefined {
  if (!Array.isArray(messages) || messages.length === 0) return undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i]
    if (!row || typeof row !== "object") continue
    const info = "info" in row && row.info && typeof row.info === "object" ? (row.info as Record<string, unknown>) : (row as Record<string, unknown>)
    const type = typeof info.type === "string" ? info.type : typeof info.role === "string" ? info.role : undefined
    if (type && type !== "assistant") continue
    const model = formatModelRef(info.model)
    if (model) return model
  }
  return undefined
}

/**
 * Pick the best actual model: live hook capture → last assistant message → session selection.
 */
export function pickActualModel(input: {
  live?: string
  messages?: unknown
  sessionInfo?: unknown
}): string | undefined {
  return (
    formatModelRef(input.live) ||
    actualFromMessages(input.messages) ||
    sessionModelFrom(input.sessionInfo)
  )
}

export function certifyModel(input: {
  requested?: string
  actual?: string
  listed?: readonly ListedModel[] | Map<string, ListedModel>
}): ModelCert {
  const listed =
    input.listed instanceof Map ? input.listed : listedModelIndex(input.listed ?? [])
  const requested = formatModelRef(input.requested)
  const actual = formatModelRef(input.actual)
  const resolved = actual ? resolveUnderlying(actual, listed) : undefined
  const match = compareModels(requested, actual, listed)
  return {
    ...(requested ? { requested } : {}),
    ...(actual ? { actual } : {}),
    ...(resolved && resolved !== actual ? { resolved } : actual ? { resolved: actual } : {}),
    match,
  }
}

export function parseStrictActual(raw: unknown, fallback: StrictActual = "refuse"): StrictActual {
  if (raw === undefined || raw === null) return fallback
  if (raw === false || raw === "off" || raw === "false" || raw === "") return "off"
  if (raw === true || raw === "flag") return "flag"
  if (raw === "refuse") return "refuse"
  return fallback
}

export function isStrictActual(value: string): value is StrictActual {
  return value === "off" || value === "flag" || value === "refuse"
}

/** Startup check when a profile role model is missing: warn only (`off`) or abort setup (`refuse`). */
export type StrictTiers = "off" | "refuse"

export function parseStrictTiers(raw: unknown, fallback: StrictTiers = "refuse"): StrictTiers {
  if (raw === undefined || raw === null) return fallback
  if (raw === false || raw === "off" || raw === "false" || raw === "") return "off"
  if (raw === true || raw === "refuse") return "refuse"
  // "flag" is accepted as refuse so models.strict* stays consistent for callers who copy the other flag.
  if (raw === "flag") return "refuse"
  return fallback
}

export function isStrictTiers(value: string): value is StrictTiers {
  return value === "off" || value === "refuse"
}
