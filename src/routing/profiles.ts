import type { Config } from "../config/resolve.ts"
import { findListedModel, type Listed } from "./model-list.ts"
import type { TaskFile } from "../store/tasks.ts"

export const PROFILE_ROLES = ["chief", "scout", "worker", "reviewer", "prCreator"] as const
export const REQUIRED_PROFILE_ROLES = ["chief", "scout", "worker", "reviewer"] as const
export type ProfileRole = (typeof PROFILE_ROLES)[number]
export type RoleProfile = Record<(typeof REQUIRED_PROFILE_ROLES)[number], string> & { prCreator?: string }
export type ProfileMap = Record<string, RoleProfile>

const REF = /^[^/\s]+\/[^/\s#]+(?:#[^/\s#]+)?$/

// Built-in profiles use the four github-copilot tier aliases the install expects.
// One model per role: profile routing does not walk the tier fallback lists.
// prCreator is optional on a user profile. Omitted means the profile worker model.
export const DEFAULT_PROFILES: ProfileMap = {
  economy: {
    chief: "github-copilot/tier-mid",
    scout: "github-copilot/tier-cheap",
    worker: "github-copilot/tier-mid",
    reviewer: "github-copilot/tier-strong",
    prCreator: "github-copilot/tier-mid",
  },
  balanced: {
    chief: "github-copilot/tier-strong",
    scout: "github-copilot/tier-cheap",
    worker: "github-copilot/tier-mid",
    reviewer: "github-copilot/tier-strong#high",
    prCreator: "github-copilot/tier-mid",
  },
  careful: {
    chief: "github-copilot/tier-strong#high",
    scout: "github-copilot/tier-mid",
    worker: "github-copilot/tier-strong#high",
    reviewer: "github-copilot/tier-strong",
    prCreator: "github-copilot/tier-strong#high",
  },
}

/** Model ref for a role. prCreator falls back to the worker model when the profile omits it. */
export function profileModelRef(profile: RoleProfile, role: ProfileRole) {
  if (role === "prCreator") return profile.prCreator?.trim() || profile.worker
  return profile[role]
}

export function parseRouting(raw: unknown, fallback: Config["routing"], warn: (message: string) => void): Config["routing"] {
  if (raw === undefined || raw === null || raw === "") return fallback
  const text = String(raw).trim()
  if (text === "tiers" || text === "profile") return text
  warn(`opencode-chief-of-staff: models.routing must be "tiers" or "profile", not "${text}". Using "${fallback}".`)
  return fallback
}

export function parseProfiles(raw: unknown): ProfileMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: ProfileMap = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    const row = value as Record<string, unknown>
    const profile = {} as RoleProfile
    let complete = true
    for (const role of REQUIRED_PROFILE_ROLES) {
      const ref = typeof row[role] === "string" ? row[role].trim() : ""
      if (!REF.test(ref)) complete = false
      profile[role] = ref
    }
    if (row.prCreator !== undefined && row.prCreator !== null && row.prCreator !== "") {
      const ref = typeof row.prCreator === "string" ? row.prCreator.trim() : ""
      if (!REF.test(ref)) complete = false
      else profile.prCreator = ref
    }
    if (complete) out[name] = profile
  }
  return out
}

export function parseProfileOrder(raw: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback]
  return raw.map((item) => String(item).trim()).filter(Boolean)
}

export function assertProfileConfig(cfg: Pick<Config, "routing" | "profile" | "profileOrder" | "profiles">) {
  if (cfg.routing !== "profile") return
  if (!cfg.profileOrder.length) throw new Error("models.profileOrder is empty. Name at least one profile.")
  for (const name of cfg.profileOrder) {
    if (!cfg.profiles[name])
      throw new Error(`models.profileOrder names "${name}", which is missing from models.profiles or is incomplete.`)
  }
  if (!cfg.profiles[cfg.profile])
    throw new Error(`models.profile "${cfg.profile}" is missing from models.profiles or is incomplete.`)
}

export function profileProviders(cfg: Pick<Config, "routing" | "profileOrder" | "profiles">) {
  const providers = new Set<string>()
  if (cfg.routing !== "profile") return providers
  for (const name of cfg.profileOrder) {
    const profile = cfg.profiles[name]
    if (!profile) continue
    for (const role of PROFILE_ROLES) {
      const provider = profileModelRef(profile, role).split("/")[0]
      if (provider) providers.add(provider)
    }
  }
  return providers
}

export function missingProfileModels(
  cfg: Pick<Config, "routing" | "profileOrder" | "profiles">,
  listed: readonly Listed[],
) {
  const missing: string[] = []
  if (cfg.routing !== "profile") return missing
  for (const name of cfg.profileOrder) {
    const profile = cfg.profiles[name]
    if (!profile) continue
    for (const role of PROFILE_ROLES) {
      const ref = profileModelRef(profile, role)
      const [id] = ref.split("#")
      if (!findListedModel(listed, id)) missing.push(`${name}.${role} (${ref})`)
    }
  }
  return missing
}

/** Names `/profile` may switch to: complete profiles in `profileOrder`, plus `models.profile` when it is complete. */
export function switchableProfiles(cfg: Pick<Config, "profile" | "profileOrder" | "profiles">) {
  const names: string[] = []
  const add = (name: string) => {
    if (!name || names.includes(name) || !cfg.profiles[name]) return
    names.push(name)
  }
  for (const name of cfg.profileOrder) add(name)
  add(cfg.profile)
  return names
}

export function roleForLabel(label: string): ProfileRole | undefined {
  if (label === "lookup" || label === "size" || label === "map" || label === "gather" || label === "gather/deep")
    return "scout"
  if (label === "impl" || label.startsWith("impl/") || label === "escalate") return "worker"
  if (label === "review" || label.startsWith("review/")) return "reviewer"
  if (label === "pr") return "prCreator"
  return undefined
}

export function nextProfile(
  cfg: Pick<Config, "profile" | "profileOrder" | "profiles">,
  recorded: Pick<TaskFile, "routeProfile" | "verify" | "profileAdvanced"> | undefined,
  advance: boolean,
) {
  const stored = recorded?.routeProfile && cfg.profiles[recorded.routeProfile] ? recorded.routeProfile : cfg.profile
  // A failed verify advances once. Later implement calls stay on that profile until the next verify.
  if (!advance || recorded?.verify !== "fail" || recorded.profileAdvanced) return stored
  const index = cfg.profileOrder.indexOf(stored)
  if (index < 0 || index >= cfg.profileOrder.length - 1)
    throw new Error(
      `Verify failed on the last profile "${stored}". Ask the user before sending another implement or escalate.`,
    )
  return cfg.profileOrder[index + 1]!
}

export function resolveProfileModel(listed: readonly Listed[], ref: string) {
  const [id, variant] = ref.split("#")
  const found = findListedModel(listed, id)
  if (!found) {
    const ids = listed.map((model) => `${model.providerID}/${model.id}`).sort()
    const shown = ids.slice(0, 12).join(", ") || "none listed"
    throw new Error(
      `Profile model "${ref}" is not in the model list (looked up "${ref}"; available: ${shown}). Define the github-copilot tier aliases, change models.profiles, or set models.routing to "tiers".`,
    )
  }
  if (variant !== undefined && !(found.variants ?? []).some((item) => item.id === variant)) {
    const have = (found.variants ?? []).map((item) => item.id)
    throw new Error(
      `Profile model "${id}" has no variant "${variant}"${have.length ? ` (available: ${have.join(", ")})` : ""}. Pick a variant the listed model exposes, change models.profiles, or set models.routing to "tiers".`,
    )
  }
  const base = `${found.providerID}/${found.id}`
  return variant ? `${base}#${variant}` : base
}
