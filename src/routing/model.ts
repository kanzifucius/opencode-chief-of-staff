import type { Config } from "../config/resolve.ts"
import { compareModels, listedModelIndex } from "../config/model-cert.ts"
import { findListedModel, pickerRef, type Listed } from "./model-list.ts"
import { activeProfileName } from "./profile-command.ts"
import { nextProfile, profileModelRef, resolveProfileModel, roleForLabel } from "./profiles.ts"
import type { ResolvedRoute, RouteInput } from "./labels.ts"
import type { GateResult } from "./gates.ts"
import type { Store } from "../store/paths.ts"
import { upsertTask } from "../store/tasks.ts"

export type { Listed } from "./model-list.ts"
export { findListedModel, pickerRef } from "./model-list.ts"

const AVAILABLE_SAMPLE = 12

/** Format a short "available: a, b, …" clause for warnings (capped). */
export function availableSample(ids: readonly string[], limit = AVAILABLE_SAMPLE) {
  if (!ids.length) return "none listed"
  const shown = ids.slice(0, limit)
  const more = ids.length > limit ? `, … (+${ids.length - limit} more)` : ""
  return `${shown.join(", ")}${more}`
}

// OpenCode's child-session Composer omits the model row (anomalyco/opencode#50795). The subagent
// tool uses `description` as the child session title, so append the routed model there.
export function titleWithModel(description: string | undefined, model: string) {
  const base = (description ?? "").trimEnd()
  if (!model) return base
  const mark = ` · ${model}`
  if (base.endsWith(mark) || base.includes(mark)) return base
  return base ? `${base}${mark}` : model
}

// When a user-defined agent runs (delegate map or [agent/<id>] pass-through), put the resolved
// id and a short tag in the child session title so a remap whose label differs from the id is clear.
export function titleWithAgent(
  description: string | undefined,
  agent: string,
  kind: "mapped" | "pass-through",
) {
  const base = (description ?? "").trimEnd()
  if (!agent) return base
  const mark = ` · ${agent} (${kind})`
  if (base.endsWith(mark) || base.includes(mark)) return base
  return base ? `${base}${mark}` : `${agent} (${kind})`
}

export async function pickTierModel(
  cfg: Config,
  models: () => Promise<readonly Listed[]>,
  tier: string,
) {
  const listed = await models()
  const missingVariants: string[] = []
  for (const [index, ref] of cfg.tiers[tier].entries()) {
    const [id, variant] = ref.split("#")
    const found = findListedModel(listed, id)
    if (!found) continue
    const known = variant === undefined || (found.variants ?? []).some((v) => v.id === variant)
    // A listed model without the requested variant is skipped. Dropping #variant would send a weaker base model.
    if (!known) {
      missingVariants.push(ref)
      continue
    }
    // Prefer the picker id OpenCode lists (alias), even when the tier entry named the underlying modelID.
    return { model: pickerRef(found, variant), index }
  }
  const ids = listed.map((model) => `${model.providerID}/${model.id}`).sort()
  const variantNote = missingVariants.length ? ` Missing variants: ${missingVariants.join(", ")}.` : ""
  throw new Error(
    `No model in tier "${tier}" is available.${variantNote} Tried: ${cfg.tiers[tier].join(", ")} (available: ${availableSample(ids)}).`,
  )
}

export type ModelChoice = {
  pickedModel?: string
  profileUsed: string
  independence: string
  raised: string
  tier: string | undefined
  routeKind: "mapped" | "pass-through" | undefined
  chiefUnread: boolean
  chiefMismatch: string
}

const READ_ONLY_CHIEF_LABELS = new Set(["lookup", "size", "map"])

export async function selectRouteModel(
  cfg: Config,
  store: Store,
  input: RouteInput,
  route: ResolvedRoute,
  gate: GateResult,
  models: () => Promise<readonly Listed[]>,
  strong: Map<string, number>,
  sessionID: string,
  sessionModel: ((sessionID: string) => Promise<string | undefined>) | undefined,
  chiefUnread: boolean,
  reject: (message: string) => Error,
): Promise<ModelChoice> {
  let tier = route.tier
  let raised = ""
  const kind = route.kind
  const work = route.work
  const label = route.label
  const task = route.task
  const recorded = gate.recorded
  const followUp = route.followUp
  const pass = route.pass
  const mapped = route.mapped
  const pinnedModel = route.pinnedModel

  if (
    cfg.routing !== "profile" &&
    (kind === "impl" || (work && kind !== "review")) &&
    recorded?.stakes === "high" &&
    tier === "cheap"
  ) {
    raised = `cheap -> mid (high stakes)`
    tier = "mid"
  }
  let independence = ""
  if (cfg.routing !== "profile" && kind === "review" && (cfg.tiers.review?.length ?? 0) > 0) {
    const listed = await models()
    const live = cfg.tiers.review.some((ref) => {
      const [id, variant] = ref.split("#")
      const found = findListedModel(listed, id)
      if (!found) return false
      return variant === undefined || (found.variants ?? []).some((item) => item.id === variant)
    })
    if (live) tier = "review"
    else independence = "Review tier has no live models; using strong (independence unverified)"
  }
  let pickedModel: string | undefined
  let profileUsed = ""
  let chiefMismatch = ""
  const routeKind: "mapped" | "pass-through" | undefined = pass ? "pass-through" : mapped ? "mapped" : undefined
  if (!followUp && routeKind) input.description = titleWithAgent(input.description, input.agent, routeKind)
  if (pinnedModel) {
    const listed = await models()
    const [id, variant] = pinnedModel.split("#")
    const found = findListedModel(listed, id)
    if (!found) {
      const ids = listed.map((model) => `${model.providerID}/${model.id}`).sort()
      throw reject(
        `Mapped model "${pinnedModel}" is not in the model list (looked up "${pinnedModel}"; available: ${availableSample(ids)}).`,
      )
    }
    if (variant !== undefined && !(found.variants ?? []).some((item) => item.id === variant)) {
      const have = (found.variants ?? []).map((item) => item.id)
      throw reject(
        `Mapped model "${id}" has no variant "${variant}"${have.length ? ` (available: ${have.join(", ")})` : ""}.`,
      )
    }
    pickedModel = pickerRef(found, variant)
    input.model = pickedModel
    if (!followUp) input.description = titleWithModel(input.description, pickedModel)
  } else if (cfg.routing === "profile" && !pass) {
    const advance = kind === "impl" || label === "escalate"
    const start = await activeProfileName(cfg, store, sessionID)
    const routed = start === cfg.profile ? cfg : { ...cfg, profile: start }
    const before = recorded?.routeProfile && cfg.profiles[recorded.routeProfile] ? recorded.routeProfile : routed.profile
    let profileName: string
    try {
      profileName = nextProfile(routed, recorded, advance)
    } catch (error) {
      throw reject(error instanceof Error ? error.message : String(error))
    }
    profileUsed = profileName
    const advanced = advance && recorded?.verify === "fail" && !recorded.profileAdvanced && profileName !== before
    if (sessionModel && sessionID) {
      const actual = await sessionModel(sessionID)
      if (actual) {
        const listed = listedModelIndex(await models())
        const chief = cfg.profiles[profileName]?.chief
        if (chief && compareModels(chief, actual, listed) === "mismatch") {
          const message = `Chief model mismatch. Profile "${profileName}" expects ${chief}, and this session is ${actual}. Switch the session model, run /profile to pick another profile, or set models.routing to "tiers".`
          if (label && READ_ONLY_CHIEF_LABELS.has(label)) {
            chiefMismatch = message
            console.warn(`opencode-chief-of-staff: ${message}`)
          } else {
            throw reject(message)
          }
        }
      } else if (!chiefUnread) {
        chiefUnread = true
        console.warn(
          "opencode-chief-of-staff: the chief session model is not available, so the profile chief model was not checked.",
        )
      }
    }
    const role = roleForLabel(label ?? "")
    const profile = cfg.profiles[profileName]
    if (role && profile) {
      const last = cfg.profileOrder[cfg.profileOrder.length - 1]
      if (
        cfg.maxStrongPerSession > 0 &&
        profileName === last &&
        (kind === "impl" || label === "escalate")
      ) {
        const used = strong.get(sessionID) ?? 0
        if (used >= cfg.maxStrongPerSession)
          throw reject(`Profile limit of ${cfg.maxStrongPerSession} reached for this session. Ask the user before using it again.`)
        strong.set(sessionID, used + 1)
      }
      pickedModel = resolveProfileModel(await models(), profileModelRef(profile, role))
      input.model = pickedModel
      tier = role
      if (!followUp) input.description = titleWithModel(input.description, pickedModel)
      if (role === "reviewer") {
        const worker = resolveProfileModel(await models(), profile.worker)
        if (worker.split("#")[0] === pickedModel.split("#")[0])
          independence = "Reviewer model matches the worker model (independence unverified)"
      }
      if (task && (kind === "impl" || kind === "review" || label === "escalate"))
        await upsertTask(store, task, {
          routeProfile: profileName,
          ...(advanced ? { profileAdvanced: true } : {}),
        })
    }
  } else if (tier) {
    if (tier === "strong" && cfg.maxStrongPerSession > 0) {
      const used = strong.get(sessionID) ?? 0
      if (used >= cfg.maxStrongPerSession)
        throw reject(`Strong-tier limit of ${cfg.maxStrongPerSession} reached for this session. Ask the user before using it again.`)
      strong.set(sessionID, used + 1)
    }
    const picked = await pickTierModel(cfg, models, tier)
    pickedModel = picked.model
    input.model = picked.model
    if (!followUp) input.description = titleWithModel(input.description, picked.model)
  }
  return { pickedModel, profileUsed, independence, raised, tier, routeKind, chiefUnread, chiefMismatch }
}
