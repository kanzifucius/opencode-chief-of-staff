import { submitTool } from "../tools/submit.ts"
import { findTool, indexTool } from "../tools/areas.ts"
import { auditTool } from "../tools/areas-audit.ts"
import { cloneTool } from "../tools/clone.ts"
import { closeTool } from "../tools/close.ts"
import { parseDelegate, type Config } from "../config/resolve.ts"
import { mapTool } from "../tools/maps.ts"
import { openTool } from "../tools/open.ts"
import { specWriteTool } from "../tools/spec.ts"
import { ticketApproveTool, ticketDraftTool } from "../tools/tickets.ts"
import { sessionCloseTool, sessionDecideTool, sessionStartTool } from "../store/sessions.ts"
import { findingsTool } from "../tools/findings.ts"
import { reviewSkipTool } from "../tools/review-skip.ts"
import { docWikiOf } from "../store/session-wiki.ts"
import { statusTool } from "../tools/status.ts"
import { prTool } from "../tools/pr.ts"
import { verifyTool } from "../tools/verify.ts"
import { worktreeTool } from "../store/worktrees.ts"

import { frictionSession, recordFriction } from "../store/friction.ts"
import type { Store } from "../store/paths.ts"
import { DELEGATE_AGENTS, pluginToolRefusal } from "../policy/tool-access.ts"
import type { Services } from "./services.ts"

// Names the home instance registers, in registration order. Tests compare the stub host to this list.
export function registeredToolNames(cfg: Config): string[] {
  const names = ["task_open"]
  if (cfg.sessions) {
    names.push(
      "session_start",
      "session_close",
      "session_decide",
    )
    if (cfg.spec) names.push("spec_write", "ticket_draft", "ticket_approve")
  }
  names.push("task_findings", "task_review_skip", "task_submit", "task_verify", "task_pr", "repo_map")
  if (cfg.worktrees) names.push("task_worktree")
  names.push("task_close")
  names.push("task_status")
  names.push("repo_index", "area_find", "repo_clone", "areas_audit")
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

// Legacy check for the four packaged delegates. Calls with no agent, and agents outside the plugin, pass here;
// the host-facing guards use pluginToolRefusal.
export function delegateRefusal(tool: string, agent: string | undefined): string | undefined {
  if (!agent || !DELEGATE_AGENTS.has(agent)) return undefined
  return pluginToolRefusal(tool, agent)
}

function chiefOnly<T extends RunningTool>(tool: T, cfg: Config): T {
  return {
    ...tool,
    execute: async (input, context) => {
      // An unnamed caller is an internal call. A named agent other than the chief is refused unless its role allows the tool.
      const refusal = context?.agent ? pluginToolRefusal(tool.name, context.agent, cfg) : undefined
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

// A refusal or failure is recorded on the session, then rethrown unchanged. session_close lists them as retro candidates.
function withFriction<T extends RunningTool>(tool: T, store: Store): T {
  return {
    ...tool,
    execute: async (input, context) => {
      try {
        return await tool.execute(input, context)
      } catch (error) {
        const session = await frictionSession(store, context?.sessionID, input?.task)
        if (session) await recordFriction(store, {
          session, tool: tool.name, task: typeof input?.task === "string" ? input.task : undefined,
          message: error instanceof Error ? error.message : String(error),
        })
        throw error
      }
    },
  } as T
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
        const guarded = withFriction(chiefOnly(tool, cfg), store)
        registered[tool.name] = guarded
        editor.add(withActivity(guarded) as unknown as Parameters<typeof editor.add>[0])
      }
      add(openTool(store, cfg))
      if (cfg.sessions) {
        add(sessionStartTool(store))
        add(sessionCloseTool(store, cfg.closeRetro, docWikiOf(cfg)))
        add(sessionDecideTool(store, docWikiOf(cfg)))
        if (cfg.spec) {
          add(specWriteTool(store, cfg))
          add(ticketDraftTool(store, cfg))
          add(ticketApproveTool(store, cfg))
        }
      }
      add(findingsTool(cfg, store))
      add(reviewSkipTool(store))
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
      }
      add(closeTool(cfg, store))
      add(statusTool(cfg, store))
      add(indexTool(cfg, store))
      add(findTool(cfg, store))
      add(cloneTool(cfg, store))
      add(auditTool(cfg, store))
      for (const warning of requiredToolWarnings(cfg, registered)) {
        if (requiredToolWarned.has(warning)) continue
        requiredToolWarned.add(warning)
        console.warn(`opencode-chief-of-staff: ${warning}`)
      }
    })
  }
}
