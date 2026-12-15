import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export const AGENT_IDS = ["chief", "scout", "worker", "reviewer", "pr-creator"] as const

const PACKAGED = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "agents")

// The packaged file for one built-in agent, exactly as /chief-init copies it into .opencode/agents/.
export function packagedAgentText(id: string) {
  return readFileSync(path.join(PACKAGED, `${id}.md`), "utf8")
}
