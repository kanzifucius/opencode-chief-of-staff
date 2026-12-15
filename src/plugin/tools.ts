import { submitTool } from "../tools/submit.ts"
import { indexTool } from "../tools/areas.ts"
import { closeTool } from "../tools/close.ts"
import { parseDelegate, type Config } from "../config/resolve.ts"
import { mapTool } from "../tools/maps.ts"
import { bugLoopTool } from "../tools/bug.ts"
import { openTool, seamsTool } from "../tools/open.ts"
import { specWriteTool } from "../tools/spec.ts"
import { ticketApproveTool, ticketDraftTool } from "../tools/tickets.ts"
import { prototypeTool } from "../tools/prototype.ts"
import { briefCloseTool, briefRetroTool, briefDecideTool, briefEnsureTool, briefGrillTool, briefMigrateTool, briefResumeTool } from "../store/sessions.ts"
import { complexityTool, findingsTool, sizeTool, stakesTool } from "../tools/sizing.ts"
import { briefWikiOf } from "../store/session-wiki.ts"
import { statusTool } from "../tools/status.ts"
import { prTool } from "../tools/pr.ts"
import { verifyTool } from "../tools/verify.ts"
import { worktreeRemoveTool, worktreeTool } from "../store/worktrees.ts"
import { stateMigrateTool } from "../store/migrate-layout.ts"

import type { Services } from "./services.ts"

// Names the home instance registers, in registration order. Tests compare the stub host to this list.
export function registeredToolNames(cfg: Config): string[] {
  const names = ["task_open", "task_seams", "task_prototype", "task_bug_loop"]
  if (cfg.briefs) {
    names.push(
      "brief_ensure",
      "brief_resume",
      "brief_close",
      "brief_retro",
      "brief_migrate",
      "brief_decide",
      "brief_grill",
    )
    if (cfg.spec) names.push("spec_write", "ticket_draft", "ticket_approve")
  }
  if (cfg.sizing) names.push("task_size")
  if (cfg.complexity) names.push("task_complexity")
  names.push("task_stakes", "task_findings", "task_submit", "task_verify", "task_pr", "repo_map")
  if (cfg.worktrees) names.push("task_worktree", "task_worktree_remove")
  names.push("task_close", "state_migrate")
  if (cfg.status) names.push("task_status")
  if (cfg.areas) names.push("repo_index")
  return names
}

type RunningTool = {
  name: string
  options?: { codemode?: boolean }
  execute: (
    input: Record<string, unknown>,
    context?: { sessionID: string; agent?: string; progress?: (update: { title: string }) => Promise<void> },
  ) => Promise<{ content?: string; metadata?: Record<string, unknown> }>
}

// Gate tools belong to the chief. A delegated agent that calls one is refused, so a worker
// cannot mark its own review finished, force a PR, or close its own task.
const DELEGATE_AGENTS = new Set(["scout", "worker", "reviewer", "pr-creator"])
const DELEGATE_TOOLS: Record<string, readonly string[]> = {
  task_submit: ["worker", "reviewer", "scout", "pr-creator"],
  task_pr: ["pr-creator"],
  task_verify: ["pr-creator", "reviewer"],
  repo_map: ["scout"],
  task_status: ["worker", "reviewer", "scout", "pr-creator"],
  repo_index: ["scout", "worker", "reviewer", "pr-creator"],
}

export function delegateRefusal(tool: string, agent: string | undefined): string | undefined {
  if (!agent || !DELEGATE_AGENTS.has(agent)) return undefined
  if (DELEGATE_TOOLS[tool]?.includes(agent)) return undefined
  return `${tool} is a chief tool. ${agent} cannot call it. Report the result with task_submit and let the chief decide.`
}

function chiefOnly<T extends RunningTool>(tool: T): T {
  return {
    ...tool,
    execute: async (input, context) => {
      const refusal = delegateRefusal(tool.name, context?.agent)
      if (refusal) throw new Error(refusal)
      return tool.execute(input, context)
    },
  } as T
}

const requiredToolWarned = new Set<string>()

// pr-creator and any [pr] map target must call task_pr and task_verify by name.
// Catalog-only tools (codemode left default) are unreachable when Code Mode is on.
export function requiredToolWarnings(
  cfg: Config,
  tools: Record<string, { options?: { codemode?: boolean } } | undefined>,
): string[] {
  const agents = new Set<string>()
  const mapped = parseDelegate(cfg.delegate).get("pr")
  if (mapped) agents.add(mapped.agent)
  if (cfg.prCreator) agents.add("pr-creator")
  const warnings: string[] = []
  for (const agent of [...agents].sort()) {
    for (const name of ["task_pr", "task_verify"] as const) {
      const tool = tools[name]
      if (!tool) {
        warnings.push(
          `${agent} is mapped for [pr], but ${name} is not registered. The agent cannot call ${name} by name.`,
        )
        continue
      }
      if (tool.options?.codemode !== false) {
        warnings.push(
          `${agent} is mapped for [pr], but ${name} stays in the Code Mode catalog. Register it as a direct tool so the agent can call ${name} by name.`,
        )
      }
    }
  }
  return warnings
}

// The tool row shows `title` while the call runs and again when it finishes. The result text is unchanged.
function withActivity<T extends RunningTool>(tool: T): T {
  return {
    ...tool,
    execute: async (input, context) => {
      const task = input?.task ? ` ${input.task}` : ""
      await context?.progress?.({ title: `${tool.name}${task}` })
      const result = await tool.execute(input, context)
      const title = String(result?.content ?? "").split("\n").find((line) => line.trim()) || `${tool.name}${task}`
      return { ...result, metadata: { ...result?.metadata, title } }
    },
  } as T
}

export async function registerTools({ ctx, cfg, store }: Services) {
  // Tools belong on every instance that can see the home store. A child moved into a
  // worktree is served by the worktree instance, and pr-creator has to call task_pr there.
  // Routing stays on the home instance.
  if (store) {
    await ctx.tool.transform((editor) => {
      // Host tool typings require a schema input and a required context. These tools already
      // accept the runtime call; the assertion keeps registration behaviour unchanged.
      const registered: Record<string, RunningTool> = {}
      const add = <T extends RunningTool>(tool: T) => {
        const guarded = chiefOnly(tool)
        registered[tool.name] = guarded
        editor.add((cfg.narrate ? withActivity(guarded) : guarded) as unknown as Parameters<typeof editor.add>[0])
      }
      add(openTool(store, cfg))
      add(seamsTool(store))
      add(prototypeTool(store))
      add(bugLoopTool(store))
      if (cfg.briefs) {
        add(briefEnsureTool(store))
        add(briefResumeTool(store))
        add(briefCloseTool(store, cfg.closeRetro, briefWikiOf(cfg)))
        add(briefRetroTool(store))
        add(briefMigrateTool(store))
        add(briefDecideTool(store))
        add(briefGrillTool(store))
        if (cfg.spec) {
          add(specWriteTool(store, cfg))
          add(ticketDraftTool(store, cfg))
          add(ticketApproveTool(store, cfg))
        }
      }
      if (cfg.sizing) add(sizeTool(cfg, store))
      if (cfg.complexity) add(complexityTool(cfg, store))
      add(stakesTool(cfg, store))
      add(findingsTool(cfg, store))
      add(submitTool(store))
      add(verifyTool(cfg, store))
      add(
        prTool(cfg, store, {
          ask: async ({ command, title, branch, base, sessionID, agent }) => {
            if (!sessionID?.startsWith("ses")) {
              throw new Error(
                "task_pr needs an OpenCode session id to ask before pushing. Call it from a session, pass session, or bind the task first.",
              )
            }
            await ctx.permission.assert({
              sessionID,
              agent: agent || "chief",
              action: "shell",
              resources: [command],
              save: ["task_pr push"],
              metadata: {
                reason: `task_pr will push ${branch} to origin and open a ${cfg.prDraft === true ? "draft " : ""}PR against ${base}: ${title}`,
              },
            })
          },
        }),
      )
      add(mapTool(cfg, store))
      if (cfg.worktrees) {
        add(worktreeTool(cfg, store))
        add(worktreeRemoveTool(cfg, store))
      }
      add(closeTool(cfg, store))
      add(stateMigrateTool(store))
      if (cfg.status) add(statusTool(cfg, store))
      if (cfg.areas) add(indexTool(cfg, store))
      for (const warning of requiredToolWarnings(cfg, registered)) {
        if (requiredToolWarned.has(warning)) continue
        requiredToolWarned.add(warning)
        console.warn(`opencode-chief-of-staff: ${warning}`)
      }
    })
  }
}
