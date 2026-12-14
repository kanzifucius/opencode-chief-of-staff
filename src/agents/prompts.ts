import type { AreaIssue } from "../tools/areas.ts"
import { areasPromptSection } from "../tools/areas.ts"
import { DONE_WHEN_ACCEPTED_FORMAT } from "../policy/brief.ts"
import { parseDelegate, stateDirOf, type Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }
export type AgentSpec = {
  id: string
  description: string
  mode: "primary" | "subagent" | "all"
  permissions: Rule[]
  prompt: string
}

export type CustomAgents = {
  // Pass-through allowlist for `[agent/<name>]` (explicit + optional discovery).
  allow: readonly string[]
  // Optional descriptions for the chief table (from discovery or config).
  descriptions?: Readonly<Record<string, string>>
}

const deny = (action: string, resource: string): Rule => ({ action, resource, effect: "deny" })
const allow = (action: string, resource: string): Rule => ({ action, resource, effect: "allow" })
const noPush = (cfg: Config) => (cfg.push === "deny" ? [deny("shell", "git push *")] : [])
const numbered = (steps: string[]) => steps.map((step, index) => `${index + 1}. ${step}`).join("\n")

// Mapped agent ids plus pass-through allowlist. Never returns a wildcard.
export function allowedSubagents(cfg: Config, custom: CustomAgents = { allow: [] }) {
  const ids = new Set<string>(["scout", "worker", "reviewer"])
  if (cfg.prCreator) ids.add("pr-creator")
  for (const entry of parseDelegate(cfg.delegate).values()) ids.add(entry.agent)
  for (const id of custom.allow) if (id) ids.add(id)
  for (const id of cfg.allowAgents) if (id) ids.add(id)
  return [...ids]
}

function customRows(cfg: Config, custom: CustomAgents) {
  const rows: string[] = []
  const seen = new Set<string>()
  for (const [label, entry] of parseDelegate(cfg.delegate)) {
    if (seen.has(label)) continue
    seen.add(label)
    const note = entry.work ? " (worktree)" : ""
    const model =
      entry.model ? `, model ${entry.model}` : entry.tier ? `, tier ${entry.tier}` : ", agent model"
    rows.push(`| \`[${label}]\` | ${entry.agent}${note}${model} |`)
  }
  const pass = [...new Set([...cfg.allowAgents, ...custom.allow])].sort()
  for (const id of pass) {
    const description = custom.descriptions?.[id]
    const suffix = description ? ` — ${description}` : ""
    rows.push(`| \`[agent/${id}]\` | ${id} (worktree, agent model)${suffix} |`)
  }
  return rows
}


function chiefPrompt(cfg: Config, custom: CustomAgents = { allow: [] }, areaIssues: AreaIssue[] = []) {
  const state = stateDirOf(cfg)
  const steps: string[] = []
  if (cfg.briefs) steps.push(renderTemplate("prompts/chief/session-brief.md", { state }))
  if (cfg.briefs && cfg.grill) steps.push(renderTemplate("prompts/chief/grill.md"))
  if (cfg.briefs && cfg.spec) {
    steps.push(renderTemplate("prompts/chief/spec.md") + (cfg.grill ? renderTemplate("prompts/chief/spec-grill.md") : ""))
    steps.push(renderTemplate("prompts/chief/tickets.md"))
  }
  let name = renderTemplate("prompts/chief/name.md")
  if (cfg.briefs) name += renderTemplate("prompts/chief/name-briefs.md", { state })
  name += renderTemplate("prompts/chief/name-rest.md")
  if (cfg.briefs) name += renderTemplate("prompts/chief/name-migrate.md", { state })
  name += renderTemplate("prompts/chief/name-end.md")
  if (cfg.seams) name += renderTemplate("prompts/chief/name-seams.md")
  if (cfg.bugLoop) name += renderTemplate("prompts/chief/name-bug.md")
  steps.push(name)
  if (cfg.areas) steps.push(renderTemplate("prompts/chief/orient.md", { areaRoot: cfg.areaRoot }))
  if (cfg.sizing) {
    steps.push(renderTemplate("prompts/chief/size.md"))
    steps.push(renderTemplate("prompts/chief/map.md", { wikiPath: cfg.wikiPath, mapMaxLines: cfg.mapMaxLines }))
    steps.push(renderTemplate("prompts/chief/gather.md"))
  }
  steps.push(renderTemplate("prompts/chief/scout-evidence.md"))
  if (cfg.complexity && cfg.routing !== "profile") {
    let rate = renderTemplate("prompts/chief/rate.md", { sizeHint: cfg.sizing ? renderTemplate("prompts/chief/rate-size.md") : "" })
    if (cfg.prototype) rate += renderTemplate("prompts/chief/rate-prototype.md")
    steps.push(rate)
  } else if (cfg.prototype) {
    steps.push(renderTemplate("prompts/chief/rate-prototype.md").trim())
  }
  if (cfg.routing !== "profile") steps.push(renderTemplate(cfg.complexity ? "prompts/chief/stakes-router.md" : "prompts/chief/stakes-plain.md"))
  if (cfg.bugLoop) steps.push(renderTemplate("prompts/chief/bug-loop.md"))
  if (cfg.worktrees) {
    let worktree = renderTemplate("prompts/chief/worktree.md")
    if (cfg.areas && cfg.cloneMissing) worktree += renderTemplate("prompts/chief/worktree-clone.md")
    if (cfg.installDeps) worktree += renderTemplate("prompts/chief/worktree-install.md")
    steps.push(worktree)
  }
  if (cfg.briefs) steps.push(renderTemplate("prompts/chief/brief.md", { state }))
  if (cfg.routing === "profile") {
    let send = renderTemplate("prompts/chief/send-profile.md")
    if (cfg.briefs) send += renderTemplate("prompts/chief/send-profile-phases.md")
    if (cfg.worktrees) send += renderTemplate("prompts/chief/send-profile-worktree.md")
    steps.push(send + renderTemplate("prompts/chief/send-profile-end.md"))
  } else if (cfg.chiefSelfImpl && cfg.complexity) {
    let send = renderTemplate("prompts/chief/send-self.md", { state })
    if (cfg.briefs) send += renderTemplate("prompts/chief/send-phases.md")
    if (cfg.worktrees) send += renderTemplate("prompts/chief/send-self-worktree.md")
    steps.push(send)
  } else {
    let send = renderTemplate(cfg.complexity ? "prompts/chief/send-worker-rated.md" : "prompts/chief/send-worker-labels.md")
    if (cfg.briefs) send += renderTemplate("prompts/chief/send-phases.md")
    if (cfg.worktrees) send += renderTemplate("prompts/chief/send-worker-worktree.md")
    steps.push(send)
  }
  if (cfg.frontier) steps.push(renderTemplate("prompts/chief/frontier.md"))
  if (cfg.reviewAxes) {
    steps.push(renderTemplate(cfg.routing === "profile" ? "prompts/chief/review-axes-profile.md" : "prompts/chief/review-axes-tiers.md"))
    steps.push(renderTemplate("prompts/chief/findings-axes.md"))
  } else {
    steps.push(renderTemplate(cfg.routing === "profile" ? "prompts/chief/review-profile.md" : "prompts/chief/review-tiers.md"))
    steps.push(renderTemplate("prompts/chief/findings.md"))
  }
  if (cfg.worktrees) steps.push(renderTemplate("prompts/chief/worktree-remove.md"))
  let verify = renderTemplate(cfg.routing === "profile" ? "prompts/chief/verify-profile.md" : "prompts/chief/verify-tiers.md")
  if (cfg.seams) verify += renderTemplate(cfg.routing === "profile" ? "prompts/chief/verify-seams-profile.md" : "prompts/chief/verify-seams-tiers.md")
  steps.push(verify)
  if (cfg.prCreator) steps.push(renderTemplate("prompts/chief/pr.md"))
  const closeWiki = cfg.closeWikiLine !== false
    ? renderTemplate("prompts/chief/close-wiki.md", { wikiPath: cfg.wikiPath })
    : renderTemplate("prompts/chief/close-wiki-off.md")
  steps.push(renderTemplate("prompts/chief/close.md", { closeWiki }))
  if (cfg.briefs) steps.push(renderTemplate(cfg.closeRetro ? "prompts/chief/session-close-retro.md" : "prompts/chief/session-close.md"))
  if (cfg.status) steps.push(renderTemplate("prompts/chief/status.md", { state }))

  const extras = customRows(cfg, custom)
  const customBlock = extras.length ? `${extras.join("\n")}\n` : ""
  const passHint = extras.some((row) => row.includes("[agent/")) ? renderTemplate("prompts/chief/pass-hint.md") : ""
  const mapHint = parseDelegate(cfg.delegate).size ? renderTemplate("prompts/chief/map-hint.md") : ""
  const chiefSelfImpl = cfg.routing !== "profile" && cfg.chiefSelfImpl && cfg.complexity
  const role = chiefSelfImpl ? renderTemplate("prompts/chief/role-self.md") : renderTemplate("prompts/chief/role.md")
  const sections = [
    role,
    renderTemplate("prompts/chief/delegating.md", {
      label: cfg.routing === "profile" ? "[impl]" : "[impl/normal]",
      modelRule: cfg.routing === "profile" ? "The active profile picks the scout, worker and reviewer models" : "Built-in labels pick a tier model",
      passHint,
      mapHint,
      implLabels: cfg.routing === "profile" ? "`[impl]`, and the older `[impl/low]`, `[impl/normal]`, `[impl/high]` labels" : "`[impl/low]`, `[impl/normal]`, `[impl/high]`",
      axesRow: cfg.reviewAxes ? renderTemplate("prompts/chief/axes-row.md") : "",
      customBlock,
      steps: numbered(steps),
    }),
  ]
  // Excerpt of the brief format, not the session template /chief-init copies.
  if (cfg.briefs)
    sections.push(renderTemplate("prompts/chief/brief-format.md", { replyLines: cfg.replyLines, state, doneWhen: DONE_WHEN_ACCEPTED_FORMAT }))
  const areaRoot = cfg.areaRoot.replace(/\\/g, "/").replace(/\/$/, "") || "areas"
  const stateLine = cfg.areas
    ? renderTemplate("prompts/chief/state-areas.md", { state, wikiPath: cfg.wikiPath, areaRoot })
    : renderTemplate("prompts/chief/state-plain.md", { state, wikiPath: cfg.wikiPath })
  let stateSection = `## State\n\n${stateLine}`
  if (cfg.push === "deny") stateSection += renderTemplate("prompts/chief/push-deny.md")
  else if (cfg.push === "ask") stateSection += renderTemplate("prompts/chief/push-ask.md")
  sections.push(stateSection)
  const migration = areasPromptSection(areaIssues)
  if (migration) sections.push(migration)
  return sections.join("\n\n")
}

function workerPrompt(cfg: Config) {
  const lines = [renderTemplate(cfg.briefs ? "prompts/worker/brief.md" : "prompts/worker/plain.md")]
  if (cfg.worktrees) lines.push(renderTemplate("prompts/worker/worktree.md"))
  lines.push(renderTemplate("prompts/worker/checks.md"))
  if (cfg.seams) lines.push(renderTemplate("prompts/worker/seams.md"))
  if (cfg.prototype) lines.push(renderTemplate("prompts/worker/prototype.md"))
  if (cfg.push === "deny") lines.push(renderTemplate("prompts/worker/push-deny.md"))
  else if (cfg.push === "ask") lines.push(renderTemplate("prompts/worker/push-ask.md"))
  if (cfg.briefs) lines.push(renderTemplate("prompts/worker/report.md", { replyLines: cfg.replyLines }))
  return lines.join(" ")
}

function reviewerPrompt(cfg: Config) {
  const lines = [renderTemplate("prompts/reviewer/intro.md")]
  if (cfg.worktrees) lines.push(renderTemplate("prompts/reviewer/worktree.md"))
  if (cfg.reviewAxes) {
    lines.push(renderTemplate("prompts/reviewer/axes.md"))
    lines.push(renderTemplate("prompts/reviewer/axis-report.md"))
  } else {
    lines.push(renderTemplate("prompts/reviewer/single.md"))
  }
  if (cfg.seams) lines.push(renderTemplate("prompts/reviewer/seams.md"))
  lines.push(renderTemplate("prompts/reviewer/reply.md", { replyLines: cfg.replyLines }))
  return lines.join(" ")
}

function prCreatorPrompt(cfg: Config) {
  const lines = [
    renderTemplate("prompts/pr-creator/open.md"),
    renderTemplate("prompts/pr-creator/body.md"),
    renderTemplate("prompts/pr-creator/sections.md"),
    renderTemplate("prompts/pr-creator/call.md"),
    renderTemplate("prompts/pr-creator/push.md"),
  ]
  if (cfg.worktrees) lines.push(renderTemplate("prompts/pr-creator/worktree.md"))
  lines.push(renderTemplate("prompts/pr-creator/reply.md", { replyLines: cfg.replyLines }))
  return lines.join(" ")
}

function scoutPrompt(cfg: Config) {
  const wiki = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const orient = cfg.areas
    ? renderTemplate("prompts/scout/orient-areas.md", { areaRoot: cfg.areaRoot })
    : renderTemplate("prompts/scout/orient-plain.md")
  return renderTemplate("prompts/scout/body.md", { wiki, mapMaxLines: cfg.mapMaxLines, orient })
}

// The built-in agents of the pattern. The plugin registers them; an agent file with the same name overrides it.
// `custom` adds per-id `allow subagent` rules and chief table rows for mapped / allowlisted user agents.
export function agentSpecs(cfg: Config, custom: CustomAgents = { allow: [] }, areaIssues: AreaIssue[] = []): AgentSpec[] {
  const subagents = allowedSubagents(cfg, custom)
  const state = stateDirOf(cfg)
  const areaRoot = cfg.areaRoot.replace(/\\/g, "/").replace(/\/$/, "") || "areas"
  const specs: AgentSpec[] = [
    {
      id: "chief",
      description:
        cfg.routing !== "profile" && cfg.chiefSelfImpl && cfg.complexity
          ? "Chief of staff. Triages, delegates, tracks status, reports. Implements simple (low complexity, low stakes) tasks itself; otherwise does not edit product code."
          : "Chief of staff. Triages, delegates, tracks status, reports. Never edits product code.",
      mode: "primary",
      permissions: [
        ...(cfg.routing !== "profile" && cfg.chiefSelfImpl && cfg.complexity ? [] : [deny("edit", "*")]),
        allow("edit", `${state}/**`),
        allow("edit", `${cfg.wikiPath.replace(/\\/g, "/").replace(/\/$/, "")}/**`),
        ...(cfg.areas ? [allow("edit", `${areaRoot}/**`)] : []),
        deny("subagent", "*"),
        ...subagents.map((id) => allow("subagent", id)),
        ...noPush(cfg),
      ],
      prompt: chiefPrompt(cfg, custom, areaIssues),
    },
    {
      id: "scout",
      description: "Finds and reads, then replies to the chief. Does not change product code or choose the repo, the size, or the next step. May call repo_map for a compact wiki map.",
      mode: "subagent",
      permissions: [deny("edit", "*"), ...noPush(cfg)],
      prompt: scoutPrompt(cfg),
    },
    {
      id: "worker",
      description: "Implements one task inside one sub-repo worktree.",
      mode: "all",
      permissions: noPush(cfg),
      prompt: workerPrompt(cfg),
    },
    {
      id: "reviewer",
      description: "Reviews a task's change against its brief. Read-only.",
      mode: "subagent",
      permissions: [deny("edit", "*"), ...noPush(cfg)],
      prompt: reviewerPrompt(cfg),
    },
  ]
  if (cfg.prCreator) {
    specs.push({
      id: "pr-creator",
      description: "Writes a pull request body and calls task_pr. Does not implement product code, push, or open the request itself.",
      mode: "subagent",
      permissions: [
        deny("edit", "*"),
        allow("edit", `${state}/**`),
        ...noPush(cfg),
      ],
      prompt: prCreatorPrompt(cfg),
    })
  }
  const stored = cfg.permissions?.roles
  if (!stored) return specs
  return specs.map((spec) => {
    const rules = stored[spec.id as keyof typeof stored]
    if (!rules) return spec
    const permissions = [...rules]
    const push = noPush(cfg)
    if (push.length && !permissions.some((rule) => rule.action === "shell" && rule.resource === "git push *" && rule.effect === "deny"))
      permissions.push(...push)
    return { ...spec, permissions }
  })
}

// The same agent as a file, for anyone who would rather install files than let the plugin register them.
export function agentFile(spec: AgentSpec) {
  const rules = spec.permissions.map((r) => `  - { action: ${r.action}, resource: ${JSON.stringify(r.resource)}, effect: ${r.effect} }`)
  const permissions = rules.length ? ["permissions:", ...rules] : []
  return ["---", `description: ${spec.description}`, `mode: ${spec.mode}`, ...permissions, "---", spec.prompt, ""].join("\n")
}
