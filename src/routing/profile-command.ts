import type { Config } from "../config/resolve.ts"
import { listTasks, upsertTask } from "../store/tasks.ts"
import { profileModelRef, switchableProfiles } from "./profiles.ts"
import type { Store } from "../store/paths.ts"

export type CommandDelivery = "steer" | "queue"

const SESSION_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export const PROFILE_USAGE =
  "Pass one profile name, or no argument to show the active profile."

export function sessionProfileId(sessionID: string) {
  return SESSION_FILE.test(sessionID) ? sessionID : ""
}

export function validProfileList(cfg: Pick<Config, "profile" | "profileOrder" | "profiles">) {
  return switchableProfiles(cfg).join(", ")
}

/** Session override when it still names a switchable profile. Otherwise `models.profile`. */
export async function activeProfileName(
  cfg: Pick<Config, "profile" | "profileOrder" | "profiles">,
  store: Store | undefined,
  sessionID: string,
) {
  const id = sessionProfileId(sessionID)
  if (!store || !id) return cfg.profile
  const raw = await store.load<{ profile?: unknown }>("profiles", id)
  const name = typeof raw?.profile === "string" ? raw.profile.trim() : ""
  return switchableProfiles(cfg).includes(name) ? name : cfg.profile
}

export async function saveSessionProfile(store: Store, sessionID: string, profile: string) {
  const id = sessionProfileId(sessionID)
  if (!id) throw new Error("This session id cannot be stored, so the profile was not changed.")
  await store.save("profiles", id, { profile })
}

/**
 * After `/profile`, move tasks that are still gated by a failed verify onto the new session
 * profile so implement/escalate are not stuck on the old (often last) route cursor.
 */
export async function clearVerifyFailGates(store: Store, profile: string) {
  const cleared: string[] = []
  for (const task of await listTasks(store)) {
    if (task.verify !== "fail" || task.profileAdvanced) continue
    if (task.routeProfile === profile && task.profileAdvanced) continue
    await upsertTask(store, task.task, { routeProfile: profile, profileAdvanced: true })
    cleared.push(task.task)
  }
  return cleared
}

export function formatActiveProfile(
  cfg: Pick<Config, "profileOrder" | "profiles">,
  name: string,
) {
  const profile = cfg.profiles[name]
  if (!profile) return `Active profile "${name}" is missing from models.profiles.`
  const order = cfg.profileOrder.join(", ")
  return [
    `Active profile: ${name}`,
    `chief: ${profileModelRef(profile, "chief")}`,
    `scout: ${profileModelRef(profile, "scout")}`,
    `worker: ${profileModelRef(profile, "worker")}`,
    `reviewer: ${profileModelRef(profile, "reviewer")}`,
    `prCreator: ${profileModelRef(profile, "prCreator")}`,
    `profileOrder: ${order}`,
  ].join("\n")
}

export function profileCommand(
  cfg: Config,
  store: Store | undefined,
  say: (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>,
) {
  return {
    name: "profile",
    description:
      "Show the active model profile for this session, or switch it with `/profile <name>`. The choice is stored per session and falls back to models.profile.",
    execute: async (input: { sessionID: string; delivery?: CommandDelivery; prompt?: { text?: string } }) => {
      const { sessionID, delivery } = input
      const reply = (text: string) => say(sessionID, text, delivery)
      if (!store) {
        await reply("No home repo was found, so the profile was not changed.")
        return
      }
      const tokens = String(input.prompt?.text ?? "").trim().split(/\s+/).filter(Boolean)
      const valid = validProfileList(cfg)
      if (tokens.length > 1) {
        await reply(`${PROFILE_USAGE} Valid profiles: ${valid}.`)
        return
      }
      if (tokens.length === 1) {
        const name = tokens[0]!
        if (!switchableProfiles(cfg).includes(name)) {
          await reply(`Unknown profile "${name}". Valid profiles: ${valid}.`)
          return
        }
        try {
          await saveSessionProfile(store, sessionID, name)
          const cleared = await clearVerifyFailGates(store, name)
          const note = cleared.length
            ? `\nCleared the verify-failed gate for ${cleared.join(", ")} onto profile "${name}".`
            : ""
          await reply(`Switched this session to profile "${name}".${note}\n${formatActiveProfile(cfg, name)}`)
        } catch (error) {
          await reply(error instanceof Error ? error.message : String(error))
          return
        }
        return
      }
      const active = await activeProfileName(cfg, store, sessionID)
      await reply(formatActiveProfile(cfg, active))
    },
  }
}
