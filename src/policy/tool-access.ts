import { parseDelegate, type Config } from "../config/resolve.ts";

// Every tool this plugin registers. Tests compare it with registeredToolNames.
export const PLUGIN_TOOLS: readonly string[] = [
  "task_open",
  "session_start",
  "session_close",
  "session_decide",
  "spec_write",
  "ticket_draft",
  "ticket_approve",
  "task_findings",
  "task_review_skip",
  "task_submit",
  "task_verify",
  "task_pr",
  "repo_map",
  "task_worktree",
  "task_close",
  "task_status",
  "repo_index",
  "area_find",
  "repo_clone",
  "areas_audit",
];

export const CHIEF = "chief";

// Gate tools belong to the chief. A delegated agent that calls one is refused, so a worker
// cannot mark its own review finished, force a PR, or close its own task.
export const DELEGATE_AGENTS = new Set([
  "scout",
  "worker",
  "reviewer",
  "pr-creator",
]);
export const DELEGATE_TOOLS: Record<string, readonly string[]> = {
  task_submit: ["worker", "reviewer", "scout", "pr-creator"],
  task_pr: ["pr-creator"],
  task_verify: ["pr-creator", "reviewer"],
  repo_map: ["scout"],
  task_status: ["worker", "reviewer", "scout", "pr-creator"],
  repo_index: ["scout", "worker", "reviewer", "pr-creator"],
  area_find: ["scout", "worker", "reviewer", "pr-creator"],
};

type DelegateConfig = Pick<Config, "delegate">;

// The packaged agent whose tools a delegate has. An agent mapped through `delegate` takes the role of its label.
function roleOf(
  agent: string,
  cfg: DelegateConfig | undefined,
): string | undefined {
  if (DELEGATE_AGENTS.has(agent)) return agent;
  if (!cfg) return undefined;
  for (const [label, entry] of parseDelegate(cfg.delegate)) {
    if (entry.agent !== agent) continue;
    const kind = label.split("/")[0];
    if (kind === "pr") return "pr-creator";
    if (kind === "review") return "reviewer";
    if (kind === "impl") return "worker";
  }
  return undefined;
}

export function isPluginTool(tool: string) {
  return PLUGIN_TOOLS.includes(tool);
}

// Plugin tools are for the chief and the agents it delegates to. Any other agent, such as build or plan,
// neither sees them nor may call them.
export function pluginToolAllowed(
  tool: string,
  agent: string | undefined,
  cfg?: DelegateConfig,
): boolean {
  if (!isPluginTool(tool)) return true;
  if (agent === CHIEF) return true;
  const role = agent ? roleOf(agent, cfg) : undefined;
  return Boolean(role && DELEGATE_TOOLS[tool]?.includes(role));
}

export function pluginToolRefusal(
  tool: string,
  agent: string | undefined,
  cfg?: DelegateConfig,
): string | undefined {
  if (pluginToolAllowed(tool, agent, cfg)) return undefined;
  if (agent && roleOf(agent, cfg)) {
    return `${tool} is a chief tool. ${agent} cannot call it. Report the result with task_submit and let the chief decide.`;
  }
  return `${tool} is a chief of staff tool. ${agent ?? "This agent"} cannot call it. Switch to the chief agent to use it.`;
}

// Remove the plugin tools this agent may not call from the outgoing request.
export function stripPluginTools(
  tools: Record<string, unknown> | undefined,
  agent: string | undefined,
  cfg?: DelegateConfig,
) {
  if (!tools) return;
  for (const name of PLUGIN_TOOLS) {
    if (name in tools && !pluginToolAllowed(name, agent, cfg))
      delete tools[name];
  }
}
