import { stateDirOf, type Config } from "../config/resolve.ts"
import type { Store } from "../store/paths.ts"
import { ensureHome, formatInit } from "./ensure.ts"

export { ensureHome, formatInit, mergeChiefSection } from "./ensure.ts"
export type { InitResult, InitStep } from "./ensure.ts"

export type CommandDelivery = "steer" | "queue"
export type CommandSay = (sessionID: string, text: string, delivery?: CommandDelivery) => Promise<void>

const USAGE = "/chief-init takes no arguments. It creates what is missing and updates what is out of date. Nothing was written."

export function initCommand(
  here: string,
  store: Store | undefined,
  say: CommandSay,
  setDefault: () => Promise<void>,
  cfg?: Config,
  // Returns one note per routed or allowlisted agent id that does not exist (empty when all exist).
  checkAgents?: () => Promise<string[]>,
) {
  const stateDir = stateDirOf(cfg ?? {})
  return {
    name: "chief-init",
    description:
      `Set up or update chief of staff in this repo: ${stateDir}/, ${cfg?.wikiPath ?? "wiki"}/, .gitignore, AGENTS.md, default_agent, and .opencode/agents/. Safe to re-run. Takes no arguments.`,
    execute: async (input: { sessionID: string; delivery?: CommandDelivery; prompt?: { text?: string } }) => {
      const delivery = input.delivery
      if (input.prompt?.text?.trim()) return say(input.sessionID, USAGE, delivery)
      try {
        const result = await ensureHome(here, store, cfg)
        await setDefault().catch((error) => {
          result.notes.push(`Could not switch the running default agent to chief (${error instanceof Error ? error.message : String(error)}).`)
        })
        if (checkAgents) {
          const missing = await checkAgents().catch((error) => [`Could not check agent ids (${error instanceof Error ? error.message : String(error)}).`])
          result.notes.push(...missing.map((note) => `Warning: ${note}`))
        }
        await say(input.sessionID, formatInit(result), delivery)
      } catch (error) {
        await say(input.sessionID, `chief-init failed: ${error instanceof Error ? error.message : String(error)}`, delivery)
      }
    },
  }
}
