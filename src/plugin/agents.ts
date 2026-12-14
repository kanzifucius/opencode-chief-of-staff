import { agentSpecs } from "../agents/prompts.ts"

import type { Services } from "./services.ts"

export async function registerAgents({ ctx, cfg, custom, areaIssues }: Services) {
  if (cfg.agents) {
    try {
      await ctx.agent.transform((editor) => {
        for (const spec of agentSpecs(cfg, custom, areaIssues))
          editor.update(spec.id, (agent) => {
            agent.description = spec.description
            agent.mode = spec.mode
            agent.system = spec.prompt
            agent.permissions = [...(agent.permissions ?? []), ...spec.permissions]
          })
      })
    } catch (error) {
      console.warn(
        `opencode-chief-of-staff: could not register built-in agents (${error instanceof Error ? error.message : String(error)}).`,
      )
    }
  }
}
