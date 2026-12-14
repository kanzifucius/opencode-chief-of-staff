import type { AreaIssue } from "../tools/areas.ts"
import { areasPromptSection } from "../tools/areas.ts"
import { DONE_WHEN_ACCEPTED_FORMAT } from "../policy/brief.ts"
import { parseDelegate, stateDirOf, type Config } from "../config/resolve.ts"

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
  if (cfg.briefs) {
    steps.push(
      `Session brief. Call \`brief_ensure\` once for this chief session (optional title and durable \`slug\`). It creates or loads \`${state}/sessions/<key>.md\` — one brief for this chat, never a second. Pass a slug so a later chief chat can \`brief_resume\` (or \`brief_ensure\` with the same slug) and keep the checklist without growing one transcript forever. Fill Goal / Scope there.`,
    )
  }
  if (cfg.briefs && cfg.grill) {
    steps.push(
      "Grill. `brief_ensure` does not start a grill. Before the first `task_open` on this brief, grill the user in rounds: ask only questions whose prerequisites are settled, recommend an answer on each, and leave the decisions to the user. Ask the ready round yourself. Do not delegate the interview. When a question needs a file, a command result, or a repo fact, send scout `[lookup]` and do not ask the user for that fact. After each answered round, call `brief_decide`. When the user confirms the shared understanding, call `brief_grill` with `confirmed`. Confirm only when `## Decisions` has a line, or the reason says the user confirmed there was nothing to decide. Skip with `brief_grill` and a one-line reason only for a single known fix. `task_open` refuses until the brief is confirmed or skipped.",
    )
  }
  if (cfg.briefs && cfg.spec) {
    steps.push(
      `Spec. A single known fix does not need a spec. When this session will have more than one task, call \`spec_write\` before the second \`task_open\`. Pass Problem, Solution, Implementation decisions, Testing decisions, and Out of scope. \`spec_write\` quotes decisions and seams already on the brief. It does not read the repo. Send scout \`[lookup]\` first when a section needs a repo fact. Check the seams with the user before treating the spec as ready. The brief then gains \`Spec: <path>\`. \`task_open\` refuses a second task on that brief until the spec file exists and Testing decisions lists at least one seam.${cfg.grill ? " Confirm or skip the grill first." : ""}`,
    )
    steps.push(
      "Tickets. When this session will have more than one task, call `ticket_draft` with each ticket's title, what it delivers, and the tickets that block it. Do not open those tickets yet. Quiz the user on granularity and edges. Leave the split to the user. After the user accepts the list, call `ticket_approve`. Then open each approved title with `task_open`. A `blockedBy` list on a second or later task must match the last approved draft. A single known fix does not need a draft. `ticket_draft` does not open tasks.",
    )
  }
  steps.push(
    `Name. Call \`task_open\` with a short title (and optional \`workItem\` such as a ticket key or area). It allocates a stable readable id — lowercase, hyphenated, length-capped, collision-safe — for example \`billing-fix-invoice\` or \`ope-10-readable-names\`.${cfg.briefs ? ` Always pass \`doneWhen\` (a runnable check, for example \`npm test\`) and \`ac\` on \`task_open\` so they are stored on the task record — do not open a task and fill those later. From a chief session with a session brief, it sets \`brief_session\` on \`${state}/tasks/<id>.md\` and regenerates the brief's ## Tasks checklist from task records.` : ""} Use that id for the worktree and every later tool.${cfg.briefs ? ` Do not write new \`${state}/briefs/<id>.md\` files; call \`brief_migrate\` once if open legacy briefs remain.` : ""} Pass \`task\` only when you must choose the id yourself. Optional \`blockedBy\` lists task ids that must finish first; they are stored and shown, and a cycle, an unknown id, or a blocker on another brief is refused. Do not rename an id once files exist. Opaque ids such as \`T-12\` remain valid.${cfg.seams ? " Pass `seams` on `task_open`, or call `task_seams` later, with the public boundary a new test observes. Prefer one existing seam. A high task needs seams before `[impl/high]`." : ""}${cfg.bugLoop ? " For a defect, pass `kind: bug` on `task_open`. Omit `kind` for a feature task." : ""}`,
  )
  if (cfg.areas)
    steps.push(`Orient. Read only the area file for this task's area (via \`repo_index\` or the path in AGENTS.md under \`${cfg.areaRoot}/\`). Area files use YAML front matter (\`repos:\` list) plus free prose. Do not read every repo's docs.`)
  if (cfg.sizing) {
    steps.push("Size. If you can name every file the task needs, call `task_size` yourself with the task id and the file paths (files, not directories). If you cannot, send scout `[size] <id>` and then call `task_size` yourself from the paths in its reply. The scout does not record the size.")
    steps.push(
      `Map (optional). For an unfamiliar sub-repo before a wide gather, send scout \`[map] <repo>\`. It surveys layout and entry points and calls \`repo_map\` to write \`${cfg.wikiPath}/maps/<repo>.md\` (at most ${cfg.mapMaxLines} lines, no code dumps). Gather does not require a map; when one exists the gather prompt points the scout at it as navigation only, not evidence.`,
    )
    steps.push("Gather, only if the size result requires it. Send scout the label it names. It replies with the paths it read, what it found, and what it ruled out. It does not write a file, and it does not choose the repo, the size, or the next step.")
  }
  steps.push(
    "Scout evidence. Treat a scout path as real only when the reply shows a grep-verified hit (or an equivalent search) for that path — not a guessed or map-only path. If a path is not grep-verified, send scout `[lookup]` again before sizing, rating, or implementing from it.",
  )
  if (cfg.complexity && cfg.routing !== "profile")
    steps.push(`Rate. Call \`task_complexity\` with the task id, the files you expect the change to edit, and two facts: whether you know what has to change in each, and whether a design choice is still open. Answer from ${cfg.sizing ? "the size on the task record and " : ""}what you have read. If you cannot answer, send scout \`[lookup]\` first.${cfg.prototype ? " When `features.prototype` is on and `design_choice` is true, settle the choice in the grill and call `task_complexity` again with `design_choice: false`, or open a separate prototype task and call `task_prototype` with the verdict and the question it settled. `[impl/*]` is refused until that verdict is on the product task. A prototype branch is not opened as a pull request unless you record that the verdict is the implementation. The product task quotes the verdict and does not cherry-pick the prototype wholesale." : ""}`)
  if (cfg.routing !== "profile")
    steps.push(
      cfg.complexity
        ? "Stakes. Call `task_stakes` with low or high before `[impl/*]`. The router refuses an implement route until stakes are recorded. High when a mistake is costly: production path, auth, payments, secrets, schema, or irreversible. Stakes is separate from size and complexity; high stakes refuses cheap-tier implement work."
        : "Stakes. Call `task_stakes` with low or high. High when a mistake is costly: production path, auth, payments, secrets, schema, or irreversible. Stakes is separate from size and complexity; high stakes refuses cheap-tier implement work.",
    )
  if (cfg.bugLoop) {
    steps.push(
      "Bug loop. Before `[impl/*]` on a `kind: bug` task, call `task_verify` and let Done when fail, or run one Done when command yourself and call `task_bug_loop` with that command. The command must be one of the Done when commands. `[impl/*]` is refused until that fail is on the task. `task_verify` does not mark the task done.",
    )
  }
  if (cfg.worktrees)
    steps.push(
      "Worktree. Call `task_worktree` with the task id and the sub-repo. One task, one repository, one worktree; never make sub-repo worktrees any other way."
        + (cfg.areas && cfg.cloneMissing ? " A missing clone is fetched from that repo's area file clone URL only." : "")
        + (cfg.installDeps
          ? " With `installDeps` on, the plugin then installs dependencies in that worktree (per-repo `settings.install`, or a lockfile default) and records pass/fail on the task; a failed install refuses `[impl/*]` and `[review]` until you fix it and call `task_worktree` again."
          : ""),
    )
  if (cfg.briefs) {
    steps.push(
      `Brief. Fill Goal / Scope on the session brief (outside the generated ## Tasks markers). Per-task Done when / AC live on the task from \`task_open\` (\`doneWhen\` and \`ac\`); amend the task record if the checks change — the checklist is regenerated from tasks. Do not write new \`${state}/briefs/<id>.md\` files. Dual-read still accepts a legacy brief for unbound tasks until they are migrated or closed. The worker and the reviewer see only the session Goal/Scope plus that task's slice — not sibling tasks.`,
    )
  }
  if (cfg.routing === "profile") {
    steps.push(
      `Send worker \`[impl] <id>\`. The worker model comes from the active profile. Do not choose a model, and do not choose the profile.${cfg.briefs ? " If the brief has `## Phases` with more than one open item, name one phase: `[impl] <id> phase N` or `phase <name>`." : ""}${cfg.worktrees ? " Its session is moved into the worktree for you." : ""} After a failed \`task_verify\`, the next \`[impl]\` or \`[escalate]\` uses the next profile. A follow-up with no label keeps the child model. If the last profile has already failed, ask the user.`,
    )
  } else if (cfg.chiefSelfImpl && cfg.complexity) {
    steps.push(
      `Self-impl or send worker. When complexity is low and stakes are low, skip the worker: implement in the worktree yourself (read and edit product code only then), write the report under \`${state}/reports/<id>.md\` when briefs are on, then verify/close as usual. The router refuses \`[impl/*]\` for those simple tasks. Otherwise send worker the \`[impl/...]\` label the rating gives.${cfg.briefs ? " If the brief has `## Phases` with more than one open item, name one phase: `[impl/…] <id> phase N` or `phase <name>`." : ""}${cfg.worktrees ? " A worker session is moved into the worktree for you." : ""}`,
    )
  } else {
    steps.push(
      `Send worker ${cfg.complexity ? "the `[impl/...]` label the rating gives" : "`[impl/low]`, `[impl/normal]` or `[impl/high]`"}.${cfg.briefs ? " If the brief has `## Phases` with more than one open item, name one phase: `[impl/…] <id> phase N` or `phase <name>`." : ""}${cfg.worktrees ? " Its session is moved into the worktree for you." : ""}`,
    )
  }
  if (cfg.frontier) {
    steps.push(
      "Ready frontier. Send a worker or a review only for a task whose blockers are done. Several ready tasks may run at once, each in its own worktree. `[lookup]` and `[gather]` may still prepare a waiting task. Closing a blocker does not start the next task.",
    )
  }
  if (cfg.reviewAxes) {
    steps.push(
      cfg.routing === "profile"
        ? "Send reviewer `[review/standards] <id>` and `[review/spec] <id>` after every implement, each as a new session. Do not send `[review]`. A task is not done until both axes have finished and `task_verify` has passed. The two reports stay separate. Do not merge or rerank findings across the axes."
        : "Send reviewer `[review/standards] <id>` and `[review/spec] <id>` after every `[impl/high]`, each as a new session. Do not send `[review]`. A high task is not done until both axes have finished. The two reports stay separate. Do not merge or rerank findings across the axes.",
    )
    steps.push(
      "Confirm findings. After both axes finish, findings on the task are pending. Read \`${state}/reports/<id>-standards.md\` and \`${state}/reports/<id>-spec.md\` before \`task_findings\`. Before `[escalate]` or a repair `[impl/*]`, send scout `[lookup]` to re-read each cited path (or run a cheap check), then call `task_findings` with confirmed and a citation (file:line plus the standard name, or the AC sentence), not-reproduced, or none when both axes had nothing to repair. Optional `axis` names which report the finding came from.",
    )
  } else {
    steps.push(
      cfg.routing === "profile"
        ? "Send reviewer `[review] <id>` after every implement, always as a new session. A task is not done until that review has finished and `task_verify` has passed."
        : `Send reviewer \`[review] <id>\` after every \`[impl/high]\`, always as a new session. A high task is not done until that review has finished.`,
    )
    steps.push(
      "Confirm findings. After a review finishes, findings on the task are pending. Before `[escalate]` or a repair `[impl/*]`, send scout `[lookup]` to re-read each cited path (or run a cheap check), then call `task_findings` with confirmed and file:line citations, not-reproduced, or none (approve / nothing to repair).",
    )
  }
  if (cfg.worktrees) steps.push("When the branch is merged or dropped, call `task_worktree_remove`, or leave it for `task_close`.")
  const closeWiki =
    cfg.closeWikiLine !== false
      ? `It folds Done when and a short outcome into one line under \`${cfg.wikiPath}/closed-tasks.md\`, removes the worktree when safe, then deletes`
      : "With `closeWikiLine` off it skips the wiki line, removes the worktree when safe, then deletes"
  steps.push(
    cfg.routing === "profile"
      ? `Verify. After every implement, call \`task_verify\` so that task's Done when: commands (from the task record / generated checklist, or legacy brief) run in the worktree. Close and \`task_pr\` refuse every task until verify passes (unless force). A failed verify moves the next \`[impl]\` or \`[escalate]\` to the next profile.${cfg.seams ? " When a task closes, the report must include a \`Red:\` line naming the command that failed before the fix." : ""}`
      : `Verify. For high or high-stakes tasks, call \`task_verify\` so that task's Done when: commands (from the task record / generated checklist, or legacy brief) run in the worktree. Close refuses those tasks until verify passes (unless force).${cfg.seams ? " When a high task closes, the report must include a \`Red:\` line naming the command that failed before the fix." : ""}`,
  )
  if (cfg.prCreator) {
    steps.push(
      "Pull request. When the work is done and review/findings/verify are clear, send `[pr] <id>` to pr-creator (or call `task_pr` yourself). It opens a **draft** PR: global `push` stays denied for agent shells; only `task_pr` may push (`prPush`, default ask). Pass `dryRun` on `task_pr` to preview the body without touching the remote.",
    )
  }
  steps.push(
    `Close. Once the branch is merged or dropped and the task is done and review/findings/verify are clear, call \`task_close\` (or \`/chief-close\`) with the task id. ${closeWiki} the legacy brief (if any), report, task record and worktree state, and regenerates the session checklist with that task checked off when bound. The session brief stays until \`brief_close\` / \`/chief-close-brief\`. No task archive. It refuses a dirty or unmerged worktree and never deletes before those gates pass. A reopen needs a new task id.`,
  )
  if (cfg.briefs)
    steps.push(
      cfg.closeRetro
        ? "Session close. When the chat is finished and checklist tasks are closed, look for friction in the session: a retry, a blocked step, a scout that could not find a file, or a review that missed a mechanical mistake. Propose one environment change: a check for a mechanical mistake, or a standards rule for a judgement call. A navigation pointer or an area note is also allowed. Call `brief_retro` with that proposal, or with none and a reason. Do not edit AGENTS.md or add a lint rule yourself. The user accepts or rejects the proposal; accepting is a later task, and `brief_retro` does not open it. Then call `brief_close` or `/chief-close-brief` to archive the session brief (status closed; file kept on disk). `brief_resume` no longer offers it as open. Close refuses while checklist tasks are still open, and while the Retro line is missing, unless force. Force archives and reports that the retro was skipped. It does not auto-fold when the last task closes."
        : "Session close. When the chat is finished and checklist tasks are closed, call `brief_close` or `/chief-close-brief` to archive the session brief (status closed; file kept on disk). `brief_resume` no longer offers it as open. It refuses while checklist tasks are still open unless force. It does not auto-fold when the last task closes.",
    )
  if (cfg.status) steps.push(`Refresh status with \`task_status\` when you need a board view; it updates \`${state}/tasks/\` from git. Closed tasks are gone from the board.`)

  const extras = customRows(cfg, custom)
  const customBlock = extras.length ? `\n${extras.join("\n")}\n` : ""
  const passHint = extras.some((row) => row.includes("[agent/"))
    ? ` For an allowlisted user agent, use \`[agent/<name>]\` (its own model; same brief and worktree gates as implement).`
    : ""
  const mapHint = parseDelegate(cfg.delegate).size
    ? ` Mapped labels send the configured agent; set \`work: true\` on a mutating agent so it moves into the task worktree.`
    : ""
  const role = cfg.routing !== "profile" && cfg.chiefSelfImpl && cfg.complexity
    ? `You coordinate by default. When a task is simple — complexity low and stakes low — skip the worker and implement it yourself in the worktree (read and edit product code only then). Otherwise you triage, delegate, track status and report; send scout \`[lookup]\` for a fact, and do not edit product code on non-simple work.`
    : `You coordinate; you do not implement. You triage, delegate, track status and report. You never edit product code, and you do not read source, diffs or logs yourself: send scout \`[lookup]\` for a fact.`
  const sections = [
    role,
    `## Delegating

Start each delegation's \`description\` with one label, then the task id: \`${cfg.routing === "profile" ? "[impl]" : "[impl/normal]"} billing-fix-invoice short title\`. ${cfg.routing === "profile" ? "The active profile picks the scout, worker and reviewer models" : "Built-in labels pick a tier model"}; never pass \`model\`.${passHint}${mapHint}

| Label | Agent |
| --- | --- |
| \`[lookup]\`, \`[size]\`, \`[map]\`, \`[gather]\`, \`[gather/deep]\` | scout |
| ${cfg.routing === "profile" ? "`[impl]`, and the older `[impl/low]`, `[impl/normal]`, `[impl/high]` labels" : "`[impl/low]`, `[impl/normal]`, `[impl/high]`"} | worker |
| \`[review]\` | reviewer |${cfg.reviewAxes ? "\n| `[review/standards]`, `[review/spec]` | reviewer |" : ""}
| \`[escalate]\` | follow-up to an existing worker or scout session |
${customBlock}
For an implementation task, in this order:

${numbered(steps)}

Code checks these steps. If a delegation is rejected, do what the error says. If a reply says blocked, or its checks fail twice, confirm any open findings first, then follow up the same \`sessionID\` with a description starting \`[escalate]\`.`,
  ]
  if (cfg.briefs)
    sections.push(`## Brief format

\`\`\`md
# <id> <title>
Goal: the outcome and why it matters, in a paragraph.
Pointers: files, issues and wiki pages to read. Paths, not pasted content.
Ruled out: what was tried or decided against.
Scope: what may change; what must not.
Done when: the exact commands that must pass.
Stop and report if: scope must grow, a check cannot pass, or anything destructive is needed.

## Phases
- [ ] optional: only when the work should be one phase per worker session
- [ ] …
\`\`\`

The worktree, the report path and the reply format are added to the delegation for you. Each reply is at most ${cfg.replyLines} lines; the detail is in \`${state}/reports/<id>.md\`. Judge by the checks a reply lists, not by its claim. A brief missing \`Goal:\`, \`Scope:\`, or a \`Done when:\` in the accepted form (${DONE_WHEN_ACCEPTED_FORMAT}) is refused. Prefer checklist tasks on the session brief over new phases; legacy \`## Phases\` still work on unbound legacy briefs. \`/chief-init\` writes \`${state}/sessions/_template.md\`. Call \`brief_migrate\` once to absorb open legacy \`${state}/briefs/<id>.md\` files into the session brief.`)
  const areaRoot = cfg.areaRoot.replace(/\\/g, "/").replace(/\/$/, "") || "areas"
  const editPlaces = cfg.areas
    ? `\`${state}/\`, \`${cfg.wikiPath}/\` and \`${areaRoot}/\` (area files only)`
    : `\`${state}/\` for work in flight, \`${cfg.wikiPath}/\` for what should outlast the task`
  sections.push(`## State

What must outlast this session goes in files: ${editPlaces}. Session briefs live under \`${state}/sessions/\`; task records under \`${state}/tasks/\`. Those are the only places you may edit.${cfg.push === "deny" ? " Pushing and merging are the user's: say which branches are ready, and never push." : cfg.push === "ask" ? " A push asks the user for approval before it runs." : ""}`)
  const migration = areasPromptSection(areaIssues)
  if (migration) sections.push(migration)
  return sections.join("\n\n")
}

function workerPrompt(cfg: Config) {
  const lines = [
    cfg.briefs
      ? "Do the task in the brief named in your prompt, and nothing beyond its scope. Read the brief first."
      : "Do the task in your prompt, and nothing beyond its scope.",
  ]
  if (cfg.worktrees)
    lines.push("Your session starts inside the task's worktree, which your prompt names. Work only there. If your working directory is not that worktree, stop and say so.")
  lines.push("Run the task's checks before you reply, and commit your work on the worktree's branch.")
  if (cfg.seams)
    lines.push("On a high task, write one failing test at a recorded seam, run it, then change product code, then run Done when. Name the red command and the green command in the report, with a Red: line.")
  if (cfg.prototype)
    lines.push("If the prompt names a prototype verdict, quote it and do not cherry-pick a prototype branch wholesale. A throwaway prototype stays on its own branch.")
  if (cfg.push === "deny") lines.push("Never push.")
  else if (cfg.push === "ask") lines.push("A push asks the user for approval before it runs.")
  if (cfg.briefs)
    lines.push(`Write the report file named in your prompt, then reply in at most ${cfg.replyLines} lines: status (done, blocked or needs-decision), decisions needed, what changed, and the checks you ran with their results.`)
  return lines.join(" ")
}

function reviewerPrompt(cfg: Config) {
  const lines = ["Review the task's change against its brief. You change nothing."]
  if (cfg.worktrees) lines.push("Your session starts inside the task's worktree, which your prompt names.")
  if (cfg.reviewAxes) {
    lines.push(
      "The label picks one axis. `[review/standards]` checks documented standards and the smell list in the prompt. `[review/spec]` checks Goal, Scope, Done when, AC, and seams when they are recorded. Keep the axes separate. Cite a standard file and rule, or quote the spec line.",
    )
    lines.push("Write the axis report named in the prompt. If you cannot write it, the plugin saves your reply there.")
  } else {
    lines.push("Read the brief, read the diff of the worktree's branch against its base, and run the brief's checks.")
  }
  if (cfg.seams)
    lines.push("When seams are recorded, check that new tests sit on those seams and do not assert private helpers.")
  lines.push(`Reply in at most ${cfg.replyLines} lines: verdict (approve or changes-needed), then findings, most serious first, each with file and line.`)
  return lines.join(" ")
}

function prCreatorPrompt(cfg: Config) {
  const lines = [
    "You open a draft pull request for one finished task. You do not implement product changes.",
    "Read the brief slice and the worktree diff against the task base. Compose a Matt Pocock–style PR body with exactly these sections, no preamble:",
    "## Summary (smallest visual: file tree, call tree, shaped diff, or short pseudocode), ## Evidence (Before / After — not only “tests are green”), ## Merge Danger (Door: one-way or two-way; Blast Radius: one word).",
    "Then call `task_pr` with the task id, your title, and that body. Prefer draft (default). Do not pass force unless the chief said so.",
    "Never run `git push` or `gh pr create` yourself — only `task_pr` may push, and global push stays denied.",
  ]
  if (cfg.worktrees) lines.push("Your session starts inside the task's worktree, which your prompt names.")
  lines.push(`Reply in at most ${cfg.replyLines} lines: PR URL or dry-run note, title, and whether it is draft.`)
  return lines.join(" ")
}

function scoutPrompt(cfg: Config) {
  const wiki = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
  const orient = cfg.areas
    ? `Before you search, read the task's area file (use \`repo_index\` or open \`${cfg.areaRoot}/<area>.md\` — YAML front matter lists repos; prose is below), then read each relevant sub-repo's AGENTS.md as a file. Do not load every area.`
    : `Read a sub-repo's AGENTS.md as a file before you search in it.`
  return `You find and read, and you reply to the chief. You never change product code. You do not write a findings file. You do not choose the repo, the size, or the next step. You may call \`repo_map\` only for a compact wiki map under \`${wiki}/maps/\`.

Reply with the paths you read, what you found, and what you ruled out. Every path you name must be grep-verified (or an equivalent search hit) in this reply — never invent a path from memory or from a map alone. Say which grep/search confirmed it.

- \`[lookup]\`: that reply, in at most 10 lines.
- \`[size]\`: search (glob, grep) for the candidate files: every file the task might change or must be checked against, and the docs that define what it must do. Do not rule candidates out and do not read whole files. Do not call \`task_size\`. The chief records the size.
- \`[map]\`: survey one sub-repo's layout and entry points. Produce a compact map (no code dumps), then call \`repo_map\` with that markdown (at most ${cfg.mapMaxLines} lines). Do not choose the next step.
- \`[gather]\` and \`[gather/deep]\`: if the prompt names a navigation map, read it first for orientation only (not evidence), then read the paths the chief names. Same reply: paths read, what you found, and what you ruled out. Do not write a file.

${orient}`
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
        cfg.chiefSelfImpl && cfg.complexity
          ? "Chief of staff. Triages, delegates, tracks status, reports. Implements simple (low complexity, low stakes) tasks itself; otherwise does not edit product code."
          : "Chief of staff. Triages, delegates, tracks status, reports. Never edits product code.",
      mode: "primary",
      permissions: [
        ...(cfg.chiefSelfImpl && cfg.complexity ? [] : [deny("edit", "*")]),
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
      description: "Writes a Matt-style draft PR body and calls task_pr. Does not implement product code or push via shell.",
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
