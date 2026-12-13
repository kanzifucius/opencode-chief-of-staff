# opencode-chief-of-staff

An [OpenCode](https://opencode.ai) V2 plugin for the chief of staff pattern: one coordinating agent in a home repo that delegates work in sub-repos to sub-agents.

This plugin is based on the **home-repo pattern** idea: keep orchestration, briefs, wiki and area notes in one home repository, clone product work into nested or sibling sub-repos, and run implementers inside per-task worktrees so each sub-repo's `AGENTS.md` and skills load correctly.

The pattern usually lives in prompts, and prompts get skipped. This plugin moves the rules that matter into code. A delegation that skips a step is rejected with a message saying what to do next.

> Status: version 0.1.3, first release. Read [What was tested](#what-was-tested) before relying on it. It has not been run on GitHub Copilot models.

## What it does

| Part | Option | What code does |
| --- | --- | --- |
| Routing | always on | Every delegation starts with a label such as `[impl/normal]`. The label picks the model tier. A model passed by the caller is dropped. |
| Sizing | `sizing` | `task_size` counts the files a task needs and stores that on the task record. A heavy task is gathered by a scout, which replies to the chief, before it is implemented. |
| Complexity | `complexity` | `task_complexity` maps three factual answers to `low`, `normal` or `high`. An `[impl/*]` label that disagrees is corrected. |
| Prototype | `features.prototype` | Off by default. When on, `[impl/*]` refuses while the stored rating has `design_choice: true` until `task_prototype` records a verdict. A later `task_complexity` with `design_choice: false` clears the gate. |
| Bug loop | `features.bugLoop` | Off by default. When on, a task opened with `kind: bug` refuses `[impl/*]` until `task_verify` records `fail`, or `task_bug_loop` records one Done when command. `task_verify` does not mark the task done. A task with `kind` omitted is unchanged. |
| Stakes | always on | `task_stakes` records `low` or `high` on the task. High means a mistake is costly (production, auth, payments, secrets, schema, irreversible). When `features.complexity` is on, `[impl/*]` is refused until stakes are set. A high-stakes `[impl/low]` is raised off the cheap tier to mid. |
| Chief self-impl | `chiefSelfImpl` | When complexity is `low` and stakes are `low`, the chief skips the worker and implements in the worktree itself. The router refuses `[impl/*]` for those tasks. Requires `complexity`. On by default. |
| Findings | always on | After a review finishes, findings on the task are `pending`. `[escalate]` and a follow-up `[impl/*]` are refused until `task_findings` records `confirmed` (with file:line citations), `not-reproduced`, or `none`. |
| Open | always on | `task_open` allocates a stable readable task id from a title (optional `workItem` prefix, collision-safe). The id is the filename key for briefs, worktrees and close. Opaque ids such as `T-12` stay valid. Optional `seams` sit beside Done when. Optional `kind: bug` marks a defect. |
| Seams | `features.seams` | Off by default. When on, `[impl/high]` refuses until the task has seams, and high `task_close` refuses until the report has a `Red:` line. A high task opened before the flag was turned on is refused at the next `[impl/high]` until seams are written. There is no automatic backfill. `task_seams` writes seams onto an open task. |
| Session brief | `briefs` | `brief_ensure` creates or loads a session brief at `<stateDir>/sessions/<key>.md` for the current chief OpenCode session (idempotent for that chat). Optional durable `slug` names the file so later chats can attach with the same slug or `brief_resume` (latest open brief) — checklist spans multiple transcripts without one chat growing forever. Tasks are authoritative: `task_open` stores `doneWhen` / `ac` on the task, sets `brief_session`, and regenerates the brief’s `## Tasks` block (between `<!-- chief:tasks:begin/end -->` markers) from task records. Hand-written Goal / Scope, `## Decisions`, and notes outside that block are preserved. `brief_decide` appends `D<n>: <question>. <answer>. <date>.` `brief_grill` writes `grill: confirmed` or `grill: skipped` plus a one-line reason. `[impl/*]` / `[review]` and the `context` hook hand off the session Goal/Scope plus that task’s Done when / AC (not sibling tasks). `brief_migrate` absorbs open legacy `briefs/<id>.md` files. Do not write new per-task briefs. `/chief-init` writes `<stateDir>/sessions/_template.md`. |
| Legacy briefs | `briefs` | Unbound tasks may still dual-read `<stateDir>/briefs/<id>.md` until migrated or closed. New work must not create those files. An optional `## Phases` list on a leftover legacy brief with more than one open item still requires `[impl/…] <id> phase N` (or `phase <name>`). Prefer checklist tasks on the session brief. |
| Worktrees | `worktrees` | `task_worktree` gives a task its own worktree of a sub-repo. Each `[impl/*]` and `[review]` child is moved into it before its first model request, so the sub-repo's `AGENTS.md` and skills are loaded. Creation/removal use plain `git worktree` by default, or the Worktrunk (`wt`) CLI when `git.worktrees` is `"worktrunk"`. |
| Agents | `agents` | Registers `chief`, `scout`, `worker` and `reviewer` with their permission rules. |
| Push | `git.push` | `"deny"` (default) refuses `git push` from agent shells; `"ask"` prompts you; `"allow"` lets it through. Legacy `denyPush` / `askPush` / flat `push` still map. Independent of `pr.push`. |
| PR create | always on | `task_pr` opens a draft pull request for a finished task: gates on review/findings/verify when required, pushes the task branch only (never force, never `main`/`master`), then `gh pr create`. Controlled by `pr.push` / `pr.draft` / `pr.closes`. |
| PR creator agent | `prCreator` | Registers `pr-creator` and defaults `[pr]` → that agent (mid tier, worktree). Writes a Matt-style body and calls `task_pr`. Set `prCreator: false` to omit the agent and the default map entry. |
| Task files | `tasks` | Writes `<stateDir>/tasks/<id>.md` when a worktree, session or status changes. On child idle, upserts cumulative host session cost/tokens onto the task when the host exposes them. |
| Soft budget | `taskBudgetUsd` | Optional. When greater than 0, further `[impl/high]` / `[escalate]` are refused once the task's cumulative cost exceeds the limit, unless the description includes `budget-ok`. |
| Sidebar | `sidebar` | TUI session sidebar (`sidebar.content`): session brief title/goal, checklist, agents, trees, spend and attention. |
| Footer strip | `sidebarFooterStatus` | Appends the chief status strip (open / decide / spend) to `home.footer.status`. |
| Status | `status` | `task_status` refreshes each task from git (and its report) and prints a board (id, title, status, agent, …). Groups by area when area files exist. Closed tasks are absent once `task_close` has deleted their files. |
| Verify | always on | `task_verify` runs **that task’s** `Done when:` (from the task record when `brief_session` is set, else the legacy brief) in the task worktree and records `pass` / `fail`. High or high-stakes tasks need a pass before `task_close` (unless `force`). Done when stays the runnable check. Seams say where a new test belongs. They do not replace Done when. |
| Close | always on | `task_close` / `/chief-close` apply the gates, remove the worktree when safe, regenerate the session checklist with that task checked off when bound (closed entries stay on the brief after the task file is deleted), then delete the legacy brief (if any), report, task record and worktree state. The session brief survives until `brief_close` / `/chief-close-brief`. By default they also fold Done when and a short outcome into one wiki line (`wikiPath/closed-tasks.md`); set `closeWikiLine: false` to skip that line. No task archive. Refuses dirty or unmerged worktrees, unfinished high review, pending findings, and (for high / high-stakes) a missing verify pass. A reopen needs a new task id. Without an argument, `/chief-close` shows a pick list of open tasks (id, title, status). |
| Session close | `briefs` | `brief_close` / `/chief-close-brief` archive the session brief in place (`status: closed`; file kept). Refuses while checklist tasks are still open unless `force`. When `close.retro` is on, also refuses until `brief_retro` has written a `Retro:` line. `force` then archives and the result says the retro was skipped. `brief_resume` no longer offers a closed brief as open. No auto-fold when the last task closes. Without an argument, `/chief-close-brief` shows a pick list of open briefs (slug, title, open task count). Task close does not require a retro. |
| Init permissions | `permissions` | Absent keeps today's agent rules. After `/chief-init` accepts a proposal, `permissions.source`, `permissions.ecosystems`, `permissions.commands` and `permissions.roles` hold the accepted rules for chief, scout, worker, reviewer and pr-creator. Grouped name only. |
| Init | `init` | `/chief-init` creates the working-state folder (`stateDir`, default `.chief/`, including `briefs/_template.md` and `sessions/_template.md`), the wiki directory (`wikiPath`, default `wiki/`) and `.gitignore` entries for that state folder and `repos/`. It asks whether `default_agent`, `AGENTS.md` and the agent files go in this repo or in the OpenCode user config. Confirming keeps this repo and writes `.opencode/agents/`. It adds an `areas/` sample only when no area files exist yet, and it does not create a second wiki when `wikiPath` already exists. Re-runs are safe by default (`skip`: create only what is missing). Pass `/chief-init merge` to add missing sections, keys, lines and agent frontmatter without touching user edits, or `/chief-init overwrite` to replace agent files and templates after a `.bak` copy (never wiki, areas or briefs). A re-run without a mode reports what already exists and how to choose. Also registers `/chief-close` and `/chief-close-brief`. |
| Areas | `areas` | Progressive disclosure: `AGENTS.md` lists areas; each `areas/<name>.md` is YAML front matter (`repos:`) plus free prose. `repo_index` reads them. An old loose pointer-line file is flagged (startup warning, `repo_index` / `task_status`, chief prompt) until the chief rewrites it; there is no automatic converter. |
| Clone if missing | `cloneMissing` | When on (default), `task_worktree` clones a missing repo from its recorded area-file clone URL only — never from an arbitrary caller URL. |
| Narration | `narrate` | Shows what the plugin is doing on the tool the agent called. Each plugin tool gets a live title. A subagent result starts with the route, the worktree move and, when it is known, where the child finished. User-defined routes name the resolved agent as `(mapped)` or `(pass-through)` on the narration line and on the child session title. |
| Continuation | `continuation` | On chief or worker idle, if the bound task is still `running` (or a `[review]` still `in-review`), inject a short `session.synthetic` steer to finish the next gated step or mark `needs-decision` / `blocked` with a reason. Caps retries (`continuationRetries`, default `2`), then marks `needs-decision`. |

Every part except routing can be switched off. See [Using routing alone](#using-routing-alone).

## Requirements

- OpenCode V2. Developed and run on 2.4.5. It does not work on V1, which has a different plugin API.
- `git` on the path.
- To run the tests: Node 22.18 or later.

## Install

The package is not on npm. Install it from git or from a local copy.

### From git

```bash
opencode plugin add github:kanzifucius/opencode-chief-of-staff
```

This installs the plugin and adds it to your global OpenCode configuration.

### From a local copy

```bash
git clone https://github.com/kanzifucius/opencode-chief-of-staff.git
```

Then list the directory in the `plugins` of the home repo's `opencode.jsonc`:

```jsonc
{
  "plugins": ["/path/to/opencode-chief-of-staff"]
}
```

A relative path such as `"./tools/opencode-chief-of-staff"` works too. To pass options, use the object form:

```jsonc
{
  "plugins": [{ "package": "/path/to/opencode-chief-of-staff", "options": { "push": "ask" } }]
}
```

### From npm (later)

Not published. When it is, the entry is the package name: `"plugins": ["opencode-chief-of-staff"]`.

## Set up the home repo

The plugin assumes this layout. `.chief/` (or legacy `state/`) and `repos/` are in the home repo's `.gitignore`.

```
home/                      the home repo; start OpenCode here, with the chief agent
  opencode.jsonc
  .chief/                  working state (tasks, session briefs, legacy briefs, reports, worktrees); gitignored
  wiki/                    long-lived notes; the chief may edit it; committed
  areas/                   area files (YAML front matter + prose); committed
  repos/
    payments-api/          a clone of a sub-repo
    payments-api.wt/billing-fix-invoice/  a task's worktree, made by task_worktree
```

1. Run `/chief-init` once in the home repo, and again in a sub-repo if you open that repo on its own. It adds `.chief/` (including `.chief/briefs/_template.md` and `.chief/sessions/_template.md`) for new installs, the wiki at `wikiPath` (default `wiki/`), and gitignore entries for the state folder and `repos/`. Existing installs that already have a `state/` folder keep using it when `stateDir` is unset; there is no migration or rename. It then asks where to put `default_agent`, `AGENTS.md` and the agent files. Confirm, or leave the answer as local, and this repo gets `opencode.jsonc`, `AGENTS.md`, and `.opencode/agents/chief.md`, `scout.md`, `worker.md` and `reviewer.md`. Choose the OpenCode user config and the same files are written under `~/.config/opencode/` (or `$XDG_CONFIG_HOME/opencode`), with the agent files in `agents/` rather than `.opencode/agents/`. It adds an `areas/` sample only when that folder has no area files yet. Set `wikiPath` (for example `docs/wiki`) when the wiki already lives somewhere else. A later run defaults to `skip` (create only what is missing). Pass `/chief-init merge` to add missing sections, keys, lines and agent frontmatter without touching user edits, or `/chief-init overwrite` to refresh agent files and templates after a `.bak` copy (never wiki, areas or briefs). With no mode on a re-run, it keeps `skip` and reports what exists plus how to choose.
2. Fill in each area file under `areas/` with YAML front matter listing repos (`name`, `path`, `clone`, optional `branch`, `notes`, and `settings` such as `branchTemplate`), and free prose below for people. An old loose pointer-line file is left for the chief to rewrite (see [Areas](#areas-progressive-disclosure)); the plugin does not convert it.
3. Define the four **picker aliases** under the `github-copilot` provider and point each at a model you have. Profile routing is the default and uses those aliases. Start the chief session on `github-copilot/tier-strong`, the balanced chief model. The live model list is matched on `provider/id` (the alias key below), not only on the underlying `modelID`. Optional `#variant` selects a variant the listed model actually exposes. A missing profile model or variant refuses the route; the plugin does not fall back to a tier list. Set `models.routing` to `"tiers"` to keep the label table. That mode also uses the aliases below, and `models.tiers` may name a real `provider/modelID`.

```jsonc
{
  "providers": {
    "github-copilot": {
      "models": {
        "tier-cheap":  { "modelID": "<small, fast model>",   "name": "Tier: cheap" },
        "tier-wide":   { "modelID": "<large-context model>", "name": "Tier: wide" },
        "tier-mid":    { "modelID": "<everyday coding model>", "name": "Tier: mid" },
        "tier-strong": { "modelID": "<strongest model>",     "name": "Tier: strong" }
      }
    }
  },
  "plugins": [{
    "package": "opencode-chief-of-staff",
    "options": {}
    // Profile routing is the default. The built-in profiles use the four aliases above.
    // Start the chief session on github-copilot/tier-strong.
  }]
}
```

To keep the label table, set the routing explicitly:

```jsonc
{
  "plugins": [{
    "package": "opencode-chief-of-staff",
    "options": {
      "models": {
        "routing": "tiers",
        "tiers": {
          "cheap":  ["github-copilot/tier-cheap"],
          "wide":   ["github-copilot/tier-wide"],
          "mid":    ["github-copilot/tier-mid#medium"],
          "strong": ["github-copilot/tier-strong"]
        }
      }
    }
  }]
}
```

At startup the plugin checks those names against `model.list()`. Each warning says what was looked up and samples the live list. By default `models.strictTiers` is `"refuse"`: setup **aborts** when a built-in profile model is missing and a profile provider is already in the live list. It does **not** refuse when the live list is empty, or when none of the profile providers appear yet. There is no fallback to `models.tiers`. With `models.routing` set to `"tiers"`, the same refuse aborts when a required tier (`cheap` / `wide` / `mid` / `strong`) has no live model, except an empty list, a list with none of the tier providers yet, or an empty optional `review` tier. Route time then walks each tier list and uses the first live entry. Set `models.strictTiers` to `"off"` to warn instead of aborting. `models.strictActual` also defaults to `"refuse"` (alias-normalised via `Model.Info.modelID`; comparison stays `unknown` when the live list is empty so aliases cannot false-positive).

4. Clone each sub-repo under `repos/` (or let `task_worktree` clone from a pointer when `cloneMissing` is on).
5. Start OpenCode in the home repo and pick the `chief` agent.

### Areas (progressive disclosure)

Keep the home `AGENTS.md` to a short list of areas. Each area file holds structured repo metadata in YAML front matter, with free prose below for people:

```md
## Areas
- billing — see `areas/billing.md`
```

```md
---
repos:
  - name: payments-api
    path: repos/payments-api
    clone: https://github.com/acme/payments-api.git
    branch: main
    notes: read its AGENTS.md first
    settings:
      branchTemplate: feat/{wi}-{task}
      install: npm ci
---

# Billing

Repos in this area. Prose for people belongs here.
```

Required per repo: `name` and `path` (`path` defaults to `<subRepoRoot>/<name>` when omitted). Optional: `clone`, `branch` (default branch), `notes`, and `settings` (string map; `branchTemplate` overrides the plugin option for that repo; `install` is the shell command `task_worktree` runs when `installDeps` is on). The chief may edit `areas/**` so it can fix area files. The chief reads only the task's area; the scout reads that area file and each relevant repo's `AGENTS.md` before gathering.

If an area file still uses the old loose pointer lines (or has no valid front matter), the plugin does **not** rewrite it. Startup logs a warning, `repo_index` and `task_status` include a reformat instruction (exact schema plus a short before/after), and the chief prompt gains the same section until the file is valid. Detection is cheap and idempotent: once the front matter parses cleanly, the warnings stop.

`examples/opencode.jsonc` is a complete configuration.

## How a task flows

The chief does these in order. Code checks each one.

1. **Session brief.** `brief_ensure` (optional title and durable `slug`) creates or loads `<stateDir>/sessions/<key>.md` for this chief OpenCode session. Pass a slug so a later chat can `brief_resume` (or `brief_ensure` with the same slug) and keep the checklist. Fill Goal / Scope there. Record each settled decision with `brief_decide`. Mark the grill with `brief_grill` when the user confirms the shared understanding, or skip with a one-line reason. When `features.grill` is on, grill in rounds before the first `task_open`: ask only questions whose prerequisites are settled, recommend an answer, and leave decisions to the user. Ask the ready round yourself. Send scout `[lookup]` for a file, command, or repo fact. `brief_ensure` does not start the grill.
2. **Name.** `task_open` with a short title (optional `workItem` ticket or area key). With `features.grill` on, a chief-session open refuses until the session brief is `confirmed` or `skipped`. With `features.spec` on, a second task on that brief refuses until `spec_write` has written `<stateDir>/sessions/<key>.spec.md` and Testing decisions lists at least one seam. A single known fix does not need a spec. The first task of a session may open without one. When the session will have more than one task, `ticket_draft` stores the proposed titles, what each delivers, and the blockers. The chief quizzes that split. `ticket_approve` records the user's acceptance. A later `task_open` must use an approved title, and its `blockedBy` list must match that draft. An edge the draft did not name is refused. `ticket_draft` does not open tasks. It allocates a stable readable id — lowercase, hyphenated, length-capped, collision-safe — such as `billing-fix-invoice` or `ope-10-readable-names`. From a chief session with a session brief it sets `brief_session` on `<stateDir>/tasks/<id>.md` (with `doneWhen` / `ac` on the task) and regenerates that brief’s `## Tasks` checklist from task records. That id is also the key for worktrees and close. Opaque ids such as `T-12` stay valid; do not rename an id once files exist. When `features.seams` is on, pass `seams` (a short string, or `{ name, catches, misses }`) or call `task_seams` later. A high task needs seams before `[impl/high]`. When `features.bugLoop` is on, pass `kind: bug` for a defect. Omit `kind` for a feature task.
3. **Size.** `task_size` with the task id and the candidate files. The result says whether the task is light or heavy.
4. **Map** (optional). For an unfamiliar sub-repo before a wide gather, scout `[map] <repo>` surveys layout and entry points and calls `repo_map` to write `wikiPath/maps/<repo>.md` (at most `mapMaxLines` lines, no code dumps). Gather does not require a map.
5. **Gather**, if heavy. A scout replies to the chief with the paths it read, what it found, and what it ruled out. It does not write a file, and it does not choose the repo, the size, or the next step. When a map exists for a touched repo, the gather prompt tells the scout to read it first as navigation only, not evidence.
6. **Rate.** `task_complexity` with the files expected to change and two facts: is the cause known, is a design choice open. The rating is stored on the task record. When `features.prototype` is on and `design_choice` is true, settle the choice in the grill and rate again with `design_choice: false`, or open a separate prototype task and call `task_prototype` with the verdict and the question it settled. `[impl/*]` is refused until that verdict is on the product task. The prototype branch is not opened as a pull request unless the chief records that the verdict is the implementation.
7. **Stakes.** `task_stakes` with `low` or `high`. High when a mistake is costly (production path, auth, payments, secrets, schema, irreversible). Separate from size and complexity. When `features.complexity` is on, `[impl/*]` is refused until stakes are set. High stakes raises cheap implement work to mid.
8. **Worktree.** `task_worktree` with the task id and the sub-repo. It fetches `origin` and branches from `origin/<default branch>` unless you pass `base`. Set `git.worktrees` to `"worktrunk"` to create trees with the Worktrunk `wt` CLI (requires `wt` on `PATH`, or set `git.worktrunk`). With `installDeps` on (default off), it then installs dependencies (`settings.install` or a lockfile default) and records pass/fail on the task.
9. **Brief.** Fill Goal / Scope on the session brief (outside the generated `## Tasks` markers). Done when / AC live on the task from `task_open`; amend the task record if checks change — the checklist is regenerated from tasks. Do not write new `<stateDir>/briefs/<id>.md` files. Call `brief_migrate` once if open legacy briefs remain. A thin or claim-only slice is refused.
10. **Implement.** When `features.complexity` is on, `[impl/*]` refuses until `task_stakes` has recorded `low` or `high`. When `features.bugLoop` is on, a `kind: bug` task must already have a failing Done when command: call `task_verify`, or run one Done when command and call `task_bug_loop`. `[impl/*]` refuses until that fail is recorded. `task_verify` does not mark the task done. When `chiefSelfImpl` is on and complexity is low with stakes low, the chief skips the worker and implements in the worktree itself (`[impl/*]` is refused). Otherwise `[impl/<level>] <id>` to the worker. When the brief has more than one open phase, name one: `[impl/<level>] <id> phase N` or `phase <name>`. The worker's session is moved into the worktree. The routed tier, model, any correction, and the current phase are written onto the task record. When `features.seams` is on and complexity is high, `[impl/high]` is refused until seams are on the task. The worker then writes one failing test at a recorded seam before changing product code, and the report names the red command and the green command.
11. **Review.** `[review] <id>` to the reviewer: a fresh session, in the same worktree, read-only. A high task is not done until that review has finished. The task record says `review: finished`, and findings become `pending`. When `features.reviewAxes` is on, send `[review/standards] <id>` and `[review/spec] <id>` instead. `[review]` is refused. Each axis writes its own report. A high task stays open until both axes finish. A task whose single `[review]` already finished keeps `review: finished`.
12. **Confirm findings.** Before `[escalate]` or a repair `[impl/*]`, send scout `[lookup]` to re-read cited paths (or run a cheap check), then `task_findings` with `confirmed` and citations, `not-reproduced`, or `none`. With `features.reviewAxes` on, read both axis reports first. A confirmed finding needs `file:line` plus the standard name, or the AC sentence. `none` means both axes had nothing to repair. The plugin does not merge the two reports into one verdict.
13. **Status.** `task_status` when you want a board; it updates `<stateDir>/tasks/` from git and each report, and shows each task's title and last routed `agent` beside its id. The kanban cards and status strip show the agent when the task record has one.
14. **Pull request.** When the work is done (and review / findings / verify are clear when those gates apply), call `task_pr` to push the task branch and open a **draft** pull request. Global `git.push` stays denied for agent shells; only `task_pr` may push, via `pr.push` (default `ask`). Pass `dryRun` to preview the Matt-style body without touching the remote.
15. **Clean up.** Once the branch is merged or dropped and the task is done (review finished, findings not pending), call `task_close` or `/chief-close`. It removes the worktree when safe, then deletes the brief, report, task record and worktree state. By default it also folds Done when and a short outcome into `wikiPath/closed-tasks.md`; set `closeWikiLine: false` to skip that line. When `features.seams` is on, a high task also needs a `Red:` line in the report unless `force`. No task archive. A reopen needs a new task id. When the session checklist is finished, call `brief_close` or `/chief-close-brief` to archive the session brief (file kept). When `close.retro` is on, call `brief_retro` first with one environment change, or with `none` and a reason. `task_worktree_remove` alone still removes only the worktree.

The first word after the label is the task id, except `[map]`, where it is the repo name.

### Labels and tiers

| Label | Tier | Agent |
| --- | --- | --- |
| `[lookup]`, `[size]`, `[map]` | cheap | scout |
| `[gather]` | wide | scout |
| `[gather/deep]` | mid | scout |
| `[impl/low]` | cheap | worker |
| `[impl/normal]` | mid | worker |
| `[impl/high]` | strong | worker |
| `[review]` | strong | reviewer |
| `[review/standards]`, `[review/spec]` | strong, or `models.tiers.review` when set | reviewer, only when `features.reviewAxes` is on |
| `[escalate]` | strong | follow-up to an existing session (remap with `agents.map.escalate` + `tier` if you want another tier) |

That table is used only when `models.routing` is `"tiers"`. The default is `"profile"`. A config with no `models` block uses the built-in `economy`, `balanced` and `careful` profiles. The person names the starting profile in `models.profile` (default `"balanced"`). Every scout label uses that profile's scout model, every implement label uses its worker model, and review uses its reviewer model. `[impl/low]`, `[impl/normal]` and `[impl/high]` stay valid and are rewritten to `[impl]`. Size still decides whether a heavy task gathers. Complexity and stakes no longer choose the model. After `task_verify` records `fail`, the next `[impl]` or `[escalate]` uses the next name in `models.profileOrder`. A later implement stays on that profile until the next verify. A follow-up with no label keeps the child model. After the last profile has failed, the next implement or escalate is refused and the chief is told to ask the user. Close and `task_pr` then require a finished review and a passing verify on every task. A known chief session model that differs from the active profile's chief model refuses the route.

### Tools

| Tool | What it does |
| --- | --- |
| `task_open` | Opens a task and allocates a stable readable id from `title` (optional `workItem` prefix; optional explicit `task`). Writes `<stateDir>/tasks/<id>.md` with the title, required `doneWhen` / `ac`, optional `blockedBy` (stored as `blocked_by`), optional `seams`, and optional `kind: bug`. When a chief session id is known (context or `session`) and a session brief exists, sets `brief_session` and regenerates that brief’s `## Tasks` checklist from task records, including a `blocked by:` line. Unknown blocker ids, a blocker on another session brief, and a cycle are refused. A waiting task stays `queued`; worker-reported `blocked` is unchanged. Without a session id, keeps the legacy open path. When `features.grill` is on, a chief-session open refuses until the brief is confirmed or skipped, and the refusal names `brief_grill`. When `features.spec` is on, a second task on the same brief refuses until the spec file exists and lists at least one seam, and the refusal names the missing spec. The same second open also refuses until `ticket_approve` has accepted a draft, and a `blockedBy` list must match that draft. The first task of a session may open without a draft. Collision-safe. Existing opaque ids remain valid. |
| `task_seams` | Records test seams on an open task. Pass a short string, or a list of `{ name, catches, misses }`. Use this when a high task was opened without seams. Regenerates the session checklist when the task is bound. |
| `brief_ensure` | Creates or loads a session brief for the current chief OpenCode session at `<stateDir>/sessions/<key>.md`. Idempotent for that chat. Optional `title` and durable `slug` on create (file named after the slug). The same slug from a later chat attaches instead of starting fresh. Optional `session` override when the host context has no session id. |
| `brief_resume` | Attaches the current chief OpenCode session to an existing open session brief. Pass `slug` to pick one; omit to attach to the latest open brief. Creates nothing — use `brief_ensure` to start. |
| `brief_close` | Explicitly archives the session brief in place (`status: closed`; file kept under `<stateDir>/sessions/`). Refuses while checklist tasks are still open unless `force`. When `close.retro` is on, also refuses until `brief_retro` has written a `Retro:` line. `force` archives and reports that the retro was skipped. `brief_resume` no longer offers it as open. `task_close` never auto-closes the session brief. |
| `brief_retro` | Records `Retro: <one proposal>` or `Retro: none. <reason>` on the session brief, outside the generated task markers. One proposal: a check, a navigation pointer, an area note, or a standards rule. Does not edit `AGENTS.md`, add a lint rule, or open a task. The user accepts or rejects the proposal. |
| `brief_migrate` | One-shot migrate: ensure the session brief, link open tasks that still use `briefs/<id>.md`, copy Goal/Scope onto the session brief and Done when onto the task record, then regenerate the checklist. Leaves legacy files unless `cleanup` is true. Closed tasks left alone. |
| `brief_decide` | Appends one decision to the session brief as `D<n>: <question>. <answer>. <date>.` under `## Decisions`, outside the generated `## Tasks` markers. Checklist regeneration leaves those lines in place. |
| `brief_grill` | Writes `grill: confirmed` or `grill: skipped` on the session brief, plus a one-line reason. Confirmed is refused when `## Decisions` is empty unless the reason says the user confirmed there was nothing to decide. Skipped requires a reason. When `features.grill` is on, `task_open` refuses until this mark is `confirmed` or `skipped`. |
| `spec_write` | Registered when `features.spec` is on. Writes `<stateDir>/sessions/<key>.spec.md` with Problem, Solution, Implementation decisions, Testing decisions, and Out of scope. Quotes decisions already on the brief and seams already on tasks bound to that brief. Does not read the repo and does not run git. Writes `Spec: <path>` on the brief. Refuses when `features.grill` is also on and the grill is not confirmed or skipped. |
| `ticket_draft` | Registered when `features.spec` is on. Stores a proposed ticket list on the session brief under `## Tickets`: title, what it delivers, and blocked by. Does not open tasks. A new draft is unapproved until `ticket_approve`. Refuses when `features.grill` is also on and the grill is not confirmed or skipped. |
| `ticket_approve` | Registered when `features.spec` is on. Marks the last ticket draft approved after the user accepts the split. Does not open tasks. Refuses when there is no draft. |
| `task_size` | Records files, repositories, bytes and approximate tokens on the task record. More than `lightMaxTokens` is heavy. `deepMinRepos` or more repositories sends the gathering to the mid tier. |
| `task_complexity` | Records the rating on the task record. High: the cause is unknown, a design choice is open, or the change spans `highMinDirs` directories. Low: none of those and at most `lowMaxFiles` files. Otherwise normal. A high task stays open until its review has finished. Calling it again with `design_choice: false` clears the prototype gate. |
| `task_prototype` | Records a prototype verdict and the question it settled on the product task. Optional `prototypeTask` marks that separate task as the throwaway branch. `implements: true` on that prototype task records that the verdict is the implementation, which `task_pr` requires before it will open a pull request for the prototype branch. |
| `task_bug_loop` | Records that one Done when command already failed for a bug task. The command must be one of that task's Done when commands. Writes `bug_loop`. Does not mark the task done. |
| `task_stakes` | Records `low` or `high` on the task. When `features.complexity` is on, `[impl/*]` is refused until this is set. High stakes refuse cheap-tier implement work and raise it to mid. Use when a mistake would touch production, auth, payments, secrets, schema, or be hard to reverse. |
| `task_findings` | Records confirmation of review or scout findings: `confirmed` (with file:line citations), `not-reproduced`, or `none`. Required after a review before `[escalate]` or a repair `[impl/*]`. With `features.reviewAxes` on, both axes must finish first. A confirmed finding then needs `file:line` plus the standard name, or the AC sentence. Optional `axis` is `standards` or `spec`. |
| `repo_map` | Writes a compact sub-repo map to `wikiPath/maps/<repo>.md` (layout and entry points, no code dumps). Refuses when over `mapMaxLines` (default 300). Used after scout `[map] <repo>`; gather does not require a map. |
| `task_worktree` | Creates the worktree (plain `git worktree add`, or Worktrunk `wt switch` when `git.worktrees` is `"worktrunk"`), or adopts an existing one, and records it (including which backend created it). One task per worktree. Also writes `<stateDir>/tasks/<id>.md`. Fetches `origin` and branches from its default branch, and stores that commit on the task. With `areas` + `cloneMissing`, clones a missing repo from its area-file clone URL first. Per-repo `settings.branchTemplate` in the area file overrides the plugin `branchTemplate` when set. With `installDeps` on, runs a dependency install in the worktree (`settings.install`, or a lockfile default) and records pass/fail on the task. |
| `task_worktree_remove` | Removes a worktree it created, via the same backend that created it. Refuses if there are uncommitted changes. Deletes the branch only if it is merged. |
| `task_verify` | Runs this task's `Done when:` commands (from the task record when `brief_session` is set, else the legacy brief) in the task worktree (timeout `verify.timeoutMs`) and records `pass` / `fail` on the task. A fail on a `kind: bug` task also stores the failing command as `bug_loop`. Verify does not mark the task done. |
| `task_pr` | Opens a draft pull request for a finished task. Refuses a throwaway prototype branch unless the chief recorded that the verdict is the implementation, even with `force`. Also refuses dirty trees, default-branch push, force-push, pending findings, unfinished high review, and (for high / high-stakes) a missing verify pass unless `force`. Pushes via `pr.push` (`ask` by default; independent of global `git.push`), then `gh pr create --draft` unless `ready` or `pr.draft: false`. Records `pr_url` / `pr_number` / `pr_draft` on the task. `dryRun` writes the Matt-style body scaffold and lists commands without touching the remote. If `gh` is missing after a successful push, writes the body and commands under `<stateDir>/reports/<id>-pr.md`. |
| `task_close` | Closes a finished task: removes the worktree when safe, regenerates the session checklist with that task checked off when bound (session brief kept until `brief_close` / `/chief-close-brief`), then deletes the legacy brief (if any), report, task record and worktree state. By default also folds Done when and a short outcome into `wikiPath/closed-tasks.md` (`closeWikiLine`, default `true`). No task archive. Refuses if not done (unless `force`), if a high review is unfinished, if findings are pending, if high / high-stakes verify has not passed, or if the worktree is dirty or unmerged. A reopen needs a new task id. |
| `task_status` | Refreshes each task from git (dirty/ahead/behind) and from its report's `status:` line. Ahead and behind are against the commit the task started from, not the local default branch. Writes `<stateDir>/tasks/` and prints id, title, status and agent (decisions first). A task with blockers prints `blocked_by=…` on its line. A full refresh also prints `Ready:` with the open tasks whose blockers are done or closed. Groups by area when area files exist. Closed tasks no longer appear. |
| `repo_index` | Lists areas, lists an area's repos, or resolves one repo by name (path, clone URL, notes). Does not clone. Includes a reformat instruction when an area file is still in the old loose format. |

### Commands

| Command | What it does |
| --- | --- |
| `/chief-init` | Server command. Creates the home-repo skeleton, including `<stateDir>/briefs/_template.md` and `<stateDir>/sessions/_template.md`, and idempotently adds the state folder (and `repos/`) to `.gitignore` without removing user lines. Asks whether `default_agent`, `AGENTS.md` and the agent files go in this repo or in the OpenCode user config. Confirming keeps this repo and writes `.opencode/agents/chief.md`, `scout.md`, `worker.md` and `reviewer.md`. Choosing global writes `agents/*.md` under the user config. Re-run modes (argument): `skip` (default — create only what is missing; leaves existing agent files, `default_agent`, and the Chief of staff section alone), `merge` (add missing AGENTS/`.gitignore`/config keys and agent frontmatter fields; never rewrite user edits), `overwrite` (replace agent files and templates after writing `.bak`; never touches wiki, areas or briefs). A re-run with no mode keeps `skip` and reports what exists plus how to choose. Skips the sample area file and the wiki directory when those already exist (`wikiPath`). The same question is a TUI prompt (command palette: Install chief of staff, or `i` on the task list). |
| `/chief-close` | Server command, registered with `/chief-init`. Pass `/chief-close <task-id>` (optional outcome and `force`), or `/chief close <task-id>` (spaced form). Without an argument a pick list of open tasks (id, title, status) asks, with an immediate reply; if none are open it says so. Prompt args skip the list. Always reports what it closed or why nothing was closed. Same gates as `task_close`. |
| `/chief-close-brief` | Server command, registered with `/chief-init`. Pass `/chief-close-brief <slug>` (optional `force`), or `/chief close-brief <slug>` (spaced form). Archives the session brief in place (file kept; `brief_resume` skips it). Without an argument a pick list of open briefs (slug, title, open task count) asks; if none are open it says so. Refuses open checklist tasks unless `force`. When `close.retro` is on, also refuses until a `Retro:` line exists. `force` archives and reports that the retro was skipped. Same behaviour as `brief_close`. |
| `/chief-board` | TUI slash command (aliases `/chief-tasks`, `/board`). Opens the kanban task panel — same as `ctrl+shift+b` and the Chief of staff tasks palette entry. Registered by the `./tui` plugin, not the server plugin. |

### Task panel

OpenCode loads the TUI half of this package from the `./tui` export. Open it with `/chief-board` (aliases `/chief-tasks`, `/board`), `ctrl+shift+b` (configurable via `keys.board`), or the command palette (Chief of staff tasks; command id `chief.board`). The first screen is a multi-column kanban board (Queued, Running, Blocked, Decide, Review, Done) built with a custom OpenTUI/Solid dialog: cards show title, load, complexity, stakes, branch, ahead, blocker ids (`blocked by …`, and `waiting` or `ready`), and flags for a finished review (`★R`), pending findings (`!`), an open pull request (`PR#n`), or a pushed branch without a PR (`pushed`). A task waiting on a blocker stays in Queued. The Blocked column is still the worker-reported `status: blocked`. When the TUI knows the active chief session and tasks are bound via `brief_session`, the board filters to that session. Narrow terminals show a sliding window of columns. Enter opens the **task slice** (Goal / Scope / Done when / AC) with a one-line link to the session brief title, then optionally the full session checklist (read-only); `i` runs the install prompt. Those board shortcuts are dialog-scoped at high priority so they do not fight the prompt. The palette also has Chief of staff status (`chief.status`): a short strip of open / decide / blocked / active counts. Opening the board or status toasts that strip, and a new `needs-decision` task raises attention when the terminal is blurred.

With `sidebar` (default on), the plugin also appends a **session sidebar** to `sidebar.content`: session brief title and Goal, checklist with status glyphs and blocker ids, active agents (model plus `mapped` / `pass-through` when relevant), worktrees, open-task spend, and attention (decide / findings / verify fail / needs PR). Sidebar shortcuts (`b` board, Enter task slice, `g` jump to child session, `↑`/`↓` or `k`/`j`, `r` refresh) are **target-scoped** to the sidebar content: they only run while that pane is focused, so they do not steal Enter or letters from the prompt or OpenCode dialogs. Override any of them under `keys.*` (or flat `keyBoard` / `keySidebarOpen` / …). Set a bind to `none` (or `""`) to disable it. Named command ids (`chief.board`, `chief.sidebar.open`, `chief.board.open`, …) can also be rebound in OpenCode’s `cli.json` keybinds. With `sidebarFooterStatus` (default on), the same strip (plus spend when known) appends to `home.footer.status`. Set `sidebarSessionOnly` (default on) to prefer tasks bound to the active chief session brief; `sidebarSections` can limit which blocks appear.

The panel and sidebar only read the resolved working-state folder. They do not route, and they do not write briefs or the task record. After `task_close`, closed tasks no longer appear on the list. `/chief-init`, `/chief-close` and `/chief-close-brief` stay slash commands on the server plugin; `/chief-board` is a TUI slash command. The TUI prompt asks the same local-or-global question and writes the same files (including the `.gitignore` state-folder line); it cannot switch the live default agent, so a new session picks up `chief`.

### Files

Working state lives under `<stateDir>/` in the home repo (default `.chief/`; gitignored). The wiki and area notes stay outside it and are committed shared knowledge.

| Path | Written by |
| --- | --- |
| `<stateDir>/tasks/<id>.md` | the task record: title, status, worktree, base, size, complexity, stakes, the last routed `tier` / `model` / `corrected`, findings confirmation, optional `verify` / `verify_detail`, optional `seams`, optional `prototype` / `prototype_question` / `prototype_of` / `prototype_implements`, optional `kind` / `bug_loop`, optional install pass/fail when `installDeps` is on, optional current `phase`, optional `pr_url` / `pr_number` / `pr_draft` / `pr_at` / `branch_pushed` when a pull request was recorded, cumulative `cost` / `tokens` / `spend` when the host reports them, and `review: finished` once a high task's review has finished |
| `<stateDir>/worktrees/<id>.json` | `task_worktree`: clone, path, branch, base, and `backend` (`git` or `worktrunk`) |
| `<stateDir>/sessions/<key>.md` | Session brief (Goal / Scope plus a generated `## Tasks` checklist between `<!-- chief:tasks:begin/end -->` markers). Key is a durable `slug` when set, otherwise the first OpenCode session id. Front matter `sessions:` lists attached OpenCode chats. Edit Goal / Scope and notes outside the markers; the checklist is regenerated from task records |
| `<stateDir>/sessions/_template.md` | `/chief-init`: the pattern for a session brief |
| `<stateDir>/briefs/<id>.md` | the chief (legacy per-task). Must contain `Goal:`, `Scope:`, and a runnable `Done when:`. Optional `## Phases` for one-phase-per-session implement. Still the hand-off artefact until session-brief routing lands |
| `<stateDir>/briefs/_template.md` | `/chief-init`: the pattern for a legacy per-task brief, including Done when and optional Phases |
| `<stateDir>/reports/<id>.md` | the worker (deleted by `task_close`) |
| `<wikiPath>/closed-tasks.md` | `task_close` / `/chief-close` when `closeWikiLine` is on (default): one durable line per closed task (outcome and Done when) |
| `<wikiPath>/maps/<repo>.md` | `repo_map` after scout `[map] <repo>`: compact navigation map (layout and entry points; at most `mapMaxLines` lines) |

## The session move

A sub-agent started from the home repo runs in the home repo, so it does not see the sub-repo's `AGENTS.md` or skills. This plugin moves it.

- When a task has a worktree, each new `[impl/*]` and `[review]` child is moved into it by the plugin, before the child's first model request. The child does not have to do anything.
- After a successful move, `session.update` sets session permission rules that deny edits under the home checkout (and the sub-repo clone when it differs), then allow the worktree. Absolute paths outside the bound tree are refused; relative edits in the worktree still follow the agent rules. Missing `session.update` is skipped.
- When the task's stakes are high, `permission.hook("evaluate")` escalates shell and edit from allow to ask. Missing hooks fail soft.
- A delegation is rejected if the task's size or complexity record lists files under the sub-repo root and the task has no worktree. A task with no records is treated the same way. A task whose files are all in the home repo stays there.
- A child that is bound to a worktree and is somewhere else can call only `opencode_session_move`. Every other tool is refused until it is in its worktree.
- When a child finishes, a mismatch is this run's directory differing from the worktree stored on the task. The activity line names the worktree the child was bound to (`Bound T-12 to repos/app.wt/T-12`) and warns only on that mismatch. A high task is not done until its review has finished; that is recorded on the task. When the host exposes session cost, cumulative tokens and USD are upserted onto the task (`cost`, `tokens`, `spend`); there is no routing log.

- `[gather]` children are not moved. They read across repos and reply to the chief. They do not write a findings file.
- In the home repo, the built-in `opencode_worktree_create` tool is refused: from there it makes a worktree of the home repo, not of a sub-repo.

`subRepoRoot` may be one path or a list (`["repos", "../kanzi"]`). A folder named in an area file's `path` is also allowed, so a clone can stay outside `repos/` (the worktree is still created under a root inside the home repo, unless that clone's folder is itself a configured root). When a worktree sits outside the home repo, the plugin records the home path in the worktree's git directory. Install the plugin globally for that layout: OpenCode finds configuration by walking up from the session's directory, so a plugin defined only in the home repo is not found from a sibling directory.

## Options

Defaults are in `src/config.ts`. Prefer the **grouped** public shape below. Flat keys still work for one release and emit one deprecation warning each at startup; when both flat and grouped set the same field, the grouped value wins. The internal `Config` object stays flat.

### `features`

| Option | Default | Meaning |
| --- | --- | --- |
| `features.sizing`, `features.complexity`, `features.briefs`, `features.worktrees`, `features.tasks`, `features.status`, `features.init`, `features.areas`, `features.cloneMissing`, `features.narrate`, `features.continuation` | `true` | Switch a part off with `false`. |
| `features.registerAgents` | `true` | Register the built-in chief / scout / worker / reviewer / pr-creator agents. (Was flat `agents`.) |
| `features.continuationRetries` | `2` | Idle steers before the continuation enforcer marks `needs-decision`. `0` marks on the first idle with no terminal status. |
| `features.installDeps` | `false` | When `true`, after `task_worktree` succeeds, run a dependency install in the worktree before the first `[impl/*]`. Prefers per-repo `settings.install`; otherwise detects `bun.lock` / `pnpm-lock.yaml` / `yarn.lock` / `package-lock.json` / `Cargo.toml` / `go.mod` / `pyproject.toml` / `requirements.txt`. Records pass/fail on the task; a failed install refuses `[impl/*]` and `[review]` until `task_worktree` is called again. Off by default (network and long installs). |
| `features.chiefSelfImpl` | `true` | When complexity is `low` and stakes are `low`, the chief skips the worker and implements itself. The router refuses `[impl/*]` for those tasks; the chief's blanket product-edit deny is lifted. Requires `features.complexity`. |
| `features.grill` | `false` | When `true`, `task_open` from a chief session refuses until the session brief grill is `confirmed` or `skipped`. A confirmed brief also needs a `## Decisions` line, unless the grill reason says the user confirmed there was nothing to decide. Needs `features.briefs`. Set only as `features.grill`. A flat `grill` key is ignored. |
| `features.spec` | `false` | When `true`, register `spec_write`, `ticket_draft`, and `ticket_approve`. A second `task_open` on a session brief refuses until `<stateDir>/sessions/<key>.spec.md` exists and Testing decisions lists at least one seam, and until the ticket draft is approved. A later open must match an approved title, and its `blockedBy` list must match that draft. The first task of a session may open without a spec or a draft. If `features.grill` is also on, `spec_write`, `ticket_draft`, and `ticket_approve` refuse until the grill is confirmed or skipped. Needs `features.briefs`. Set only as `features.spec`. A flat `spec` key is ignored. |
| `features.seams` | `false` | When `true`, a high `[impl]` needs seams on the task, and high close needs a `Red:` line in the report. Seams are stored whenever `task_open` or `task_seams` passes them, including while the flag is off. |
| `features.reviewAxes` | `false` | When `true`, `[review]` is refused and the chief sends `[review/standards]` and `[review/spec]`. Both axes must finish before a high task counts as reviewed. Two strong-tier reviews can hit `models.maxStrongPerSession` sooner. If no standards file exists, the Standards child still runs on the smell list and says that no repo standard was found. |
| `features.prototype` | `false` | When `true`, an open design choice refuses `[impl/*]` until `task_prototype` records a verdict. A later rating with `design_choice: false` clears the gate. |
| `features.frontier` | `false` | When `true`, `[impl/*]`, `[review]`, and a chief product edit for a waiting task are refused while a `blockedBy` task is still open. `[lookup]` and `[gather]` stay allowed. The refusal names the open blockers and the ready tasks. Several ready tasks may run at once, each in its own worktree. Closing a blocker does not start the next task. Grouped name only. |
| `features.bugLoop` | `false` | When `true`, a `kind: bug` task refuses `[impl/*]` until `task_verify` records `fail`, or `task_bug_loop` records one Done when command. A task with `kind` omitted is unchanged. |

### `models`

| Option | Default | Meaning |
| --- | --- | --- |
| `models.tiers` | four `github-copilot/tier-*` lists plus empty `review` | Ordered model preferences per tier (`cheap`, `wide`, `mid`, `strong` — all valid names). Optional `review` list prefers those models for `[review]` when any are live; otherwise `[review]` stays on `strong` and notes that independence is unverified. Match is against the live picker id or underlying `modelID`. The first live entry whose model and requested `#variant` are present wins. A missing variant is skipped; it is not sent as the base model. Startup warns on misses; route time fails closed when no remaining entry can be sent. A mapped pin still refuses a missing variant immediately. |
| `models.maxStrongPerSession` | `0` | Strong-tier delegations allowed per chief session. `0` means unlimited. Turning `features.reviewAxes` on can hit this cap sooner, because each high task starts two review children. |
| `models.liveCapture` | `true` | Record the model from `experimental.model.resolve` / `model.request` on bound children. That capture is preferred over assistant messages and the session selection when certifying. Set `false` to skip those hooks. If the host rejects a hook, the plugin warns once and certifies from messages and the session model. A hook that never fires uses the same fallback. Missing capture is not a mismatch. |
| `models.strictActual` | `"refuse"` | After each child idle, compare requested vs actual model (with alias normalisation via `Model.Info.modelID`). `"refuse"` (default) marks `needs-decision` and blocks further routed work on that task until the mismatch is cleared; `"flag"` marks only; `"off"` records only. Comparison is `unknown` (not a mismatch) when the live list is empty, so picker aliases cannot false-positive against underlying ids. |
| `models.strictTiers` | `"refuse"` | Startup when a **required** tier (`cheap` / `wide` / `mid` / `strong`) has **no** live models: `"refuse"` (default) aborts plugin setup; `"off"` warns only. Does not refuse when the live list is empty, when none of the configured tier providers appear yet, or when only optional `review` is empty. Single-entry tiers already fail at route time if that entry is missing. When `models.routing` is `"profile"`, the same refuse aborts setup if any role model of a profile in `models.profileOrder` is absent and a profile provider is already in the live list. |
| `models.routing` | `"profile"` | `"profile"` uses `models.profiles`. `"tiers"` keeps the label table above and is the explicit opt-in. Grouped name only. Any other value warns and stays `"profile"`. |
| `models.profile` | `"balanced"` | Starting profile when routing is `"profile"`. The chief cannot switch this per task. |
| `models.profileOrder` | `economy`, `balanced`, `careful` | Order used after a failed verify. |
| `models.profiles` | built-in `economy`, `balanced`, `careful` | Map of profile name to `chief`, `scout`, `worker`, `reviewer` and optional `prCreator` model refs (`provider/id` or `provider/id#variant`). An omitted `prCreator` uses that profile's worker model, so existing profile configs stay valid. Omitted profiles use the built-in alias set. A missing model or variant refuses the route. The plugin does not set the chief session model; a known session model that differs from the active profile's chief model refuses the route. A missing session model warns once and the route continues. Set `models.routing` to `"tiers"` to leave profile routing. |

On child idle the plugin writes `model_actual`, `model_resolved` and `model_match` (`match` / `mismatch` / `unknown`) onto the task record beside the requested `model`. The board, sidebar and `task_status` show the certified model (resolved or actual) and a `model!` / `!` marker on mismatch.

### `agents`

| Option | Default | Meaning |
| --- | --- | --- |
| `agents.map` | `{}` | Map of class label → user agent id (or `{ agent, work?, tier?, model? }`). Example: `"pr": { "agent": "pr", "work": true, "model": "openai/gpt-5.3-codex" }`. Remaps which agent runs. Model precedence: explicit `model` (fail-closed if not in the live list) → `tier` → the OpenCode agent model. Built-in labels such as `escalate` can set `tier` here (for example `"escalate": { "agent": "worker", "tier": "mid" }`) so follow-ups need not stay on strong. Startup soft-warns when a mapped id is absent from `agent.list()` (case-insensitive; does not refuse the route). (Was flat `delegate`.) |
| `agents.allow` | `[]` | Explicit allowlist for `[agent/<name>]` pass-through. Permissions stay per-id. (Was `allowAgents`.) |
| `agents.discover` | `true` | When true, `ctx.agent.list()` adds eligible user agents (`mode` `subagent` or `all`, not hidden, not the built-ins) to that allowlist and to the chief prompt table. (Was `discoverAgents`.) |
| `agents.prCreator` | `true` | When true, register the `pr-creator` agent and default `agents.map.pr` to `{ agent: "pr-creator", work: true, tier: "mid" }` unless you already mapped `pr`. |

### `git` and `pr`

| Option | Default | Meaning |
| --- | --- | --- |
| `git.push` | `"deny"` | `"deny"` refuses `git push` from agent shells; `"ask"` uses `permission.assert`; `"allow"` lets it through. Legacy `denyPush` / `askPush` still work. Does not control `task_pr`. |
| `git.statusBase` | `"main"` | Fallback branch `task_status` compares with when the task record has no stored base. |
| `git.worktrees` | `"git"` | How `task_worktree` / `task_worktree_remove` / `task_close` create and remove trees: `"git"` (plain `git worktree`) or `"worktrunk"` (the Worktrunk `wt` CLI). When `"worktrunk"` is set and `wt` is missing, the tool refuses with a clear message — it does not fall back to git. The worktree record stores which backend created it so close uses the matching one. |
| `git.worktrunk` | `""` → `wt` | Optional path or command for the Worktrunk binary when `git.worktrees` is `"worktrunk"`. Empty means `wt` on `PATH`. |
| `pr.push` | `"ask"` | How `task_pr` may push: `"ask"` prompts once, `"allow"` pushes without a prompt, `"deny"` refuses. Keep `git.push` at `"deny"` so workers still cannot push. (Was `prPush`.) |
| `pr.draft` | `true` | When true, `task_pr` creates a draft PR unless the caller passes `ready`. (Was `prDraft`.) |
| `pr.closes` | `false` | When true, the default PR body may include a `Closes` line. Off by default. (Was `prCloses`.) |

### `budget`, `paths`, thresholds, verify, close, context

| Option | Default | Meaning |
| --- | --- | --- |
| `budget.taskUsd` | `0` | Soft per-task USD budget. `0` means off. When a task's cumulative cost exceeds this, further `[impl/high]` and `[escalate]` are refused unless the description includes `budget-ok`. (Was `taskBudgetUsd`.) |
| `paths.home` | detected | The home repo. Detected as the directory above a sub-repo root that holds the OpenCode configuration. |
| `paths.stateDir` | `""` (auto → `.chief`) | Working-state folder for tasks, briefs, reports and worktrees. Empty means auto: keep using `state/` when that folder already exists (legacy installs, no migration); otherwise `.chief`. Set explicitly to force a path. `/chief-init` and the TUI install prompt create it and idempotently add `<stateDir>/` to `.gitignore`. |
| `paths.wiki` | `"wiki"` | Wiki directory `/chief-init` uses, where `task_close` writes `closed-tasks.md` when `close.wikiLine` is on, and where `repo_map` writes `maps/<repo>.md`. Set `docs/wiki` when the wiki already lives there. Committed shared knowledge; not under `stateDir`. (Was `wikiPath`.) |
| `paths.areas` | `"areas"` | Directory of area files relative to the home repo. Each file is YAML front matter plus prose. (Was `areaRoot`.) |
| `paths.repos` | `"repos"` | Where the clones and worktrees live, relative to the home repo, or absolute. A list of folders is allowed. An area-file `path` is allowed as well. (Was `subRepoRoot`.) |
| `paths.worktree` | `"{repo}.wt/{task}"` | Where a new worktree goes, relative to the root that holds the clone. (Was `worktreePath`.) |
| `paths.branch` | `"task/{task}"` | Branch made for a new worktree when `paths.branchTemplate` is empty. |
| `paths.branchTemplate` | `""` | Branch pattern, for example `"feat/{wi}-{task}"` or `"feat/{task}"` for slug ids. `{task}` is the task id, `{wi}` its trailing number (or the whole id when it has none), `{repo}` the clone name. Empty keeps `paths.branch`. A per-repo `settings.branchTemplate` in an area file overrides this. |
| `sizing.lightMaxTokens` | `30000` | Above this a task is heavy. Tokens are bytes divided by four. |
| `sizing.deepMinRepos` | `3` | Repositories from which gathering runs on the mid tier. |
| `sizing.lowNeedsSize` | `true` | `false` lets a task rated low skip the size record. |
| `complexity.highMinDirs` | `3` | Directories from which a change is rated high. |
| `complexity.lowMaxFiles` | `2` | Files up to which a change is rated low. |
| `verify.timeoutMs` | `120000` | Per-command timeout for `task_verify` (Done when: checks in the worktree). (Was `verifyTimeoutMs`.) |
| `close.wikiLine` | `true` | When `true`, `task_close` / `/chief-close` fold Done when and a short outcome into `paths.wiki/closed-tasks.md`. Set `false` to skip that line and only apply the gates, remove the worktree and delete per-task state. (Was `closeWikiLine`.) |
| `close.retro` | `false` | When `true`, `brief_close` and `/chief-close-brief` refuse until the session brief has a `Retro:` line from `brief_retro`. `force` still archives, and the result says the retro was skipped. Task close is unchanged. Set only as `close.retro`. A flat `closeRetro` key is ignored. The proposal stays on the session brief. It is not appended to `closed-tasks.md`. |
| `context.replyLines` | `10` | The reply cap written into each child's prompt, and the line budget the `context` hook uses when trimming prior assistant text on a bound child's request. |
| `context.mapMaxLines` | `300` | Hard line budget for `paths.wiki/maps/<repo>.md` written by `repo_map`. Over that, the write is refused. (Was `mapMaxLines`.) |

### `sidebar`

| Option | Default | Meaning |
| --- | --- | --- |
| `sidebar.enabled` | `true` | Register the chief session dashboard on `sidebar.content` (brief, checklist, agents, trees, spend, attention). (Was flat `sidebar`.) |
| `sidebar.footerStatus` | `true` | Append the chief status strip (and spend when known) to `home.footer.status`. (Was `sidebarFooterStatus`.) |
| `sidebar.sessionOnly` | `true` | Prefer tasks bound to the active chief session brief in the sidebar. (Was `sidebarSessionOnly`.) |
| `sidebar.sections` | `[]` | Optional allowlist of sidebar blocks: `brief`, `tasks`, `agents`, `trees`, `spend`, `attention`. Empty means all. (Was `sidebarSections`.) |

### `keys`

TUI shortcuts. Values are OpenTUI bind strings (comma-separated alternatives). Use `"none"` or `""` to disable. Sidebar binds are target-scoped to the sidebar content; board binds apply only in the kanban dialog (priority 1000).

| Option | Default | Meaning |
| --- | --- | --- |
| `keys.board` | `"ctrl+shift+b"` | Global: open the kanban board (also `/chief-board`). Command id `chief.board`. |
| `keys.sidebarUp` / `keys.sidebarDown` | `"up,k"` / `"down,j"` | Sidebar: move the checklist cursor. |
| `keys.sidebarOpen` | `"enter,return"` | Sidebar: open the task slice for the highlighted row. |
| `keys.sidebarBoard` | `"b"` | Sidebar: open the kanban board. |
| `keys.sidebarJump` | `"g"` | Sidebar: jump to the child session when known (else open the slice). |
| `keys.sidebarRefresh` | `"r"` | Sidebar: refresh the projection. |
| `keys.boardLeft` / `keys.boardRight` | `"left,h"` / `"right,l"` | Board: move between columns. |
| `keys.boardUp` / `keys.boardDown` | `"up,k"` / `"down,j"` | Board: move between cards. |
| `keys.boardOpen` | `"enter,return"` | Board: open the task slice. |
| `keys.boardInstall` | `"i"` | Board / select fallback: run the install prompt. |
| `keys.boardDismiss` | `"escape"` | Board: dismiss the dialog. |

### Migration (flat → grouped)

Flat aliases remain accepted. At startup the plugin warns once per deprecated key, for example: `option "delegate" is deprecated; use "agents.map" (see README migration).`

| Flat (legacy) | Grouped |
| --- | --- |
| `agents` (bool) | `features.registerAgents` |
| `sizing` / `complexity` / `briefs` / … (part switches) | `features.<same>` |
| `delegate` | `agents.map` |
| `allowAgents` / `discoverAgents` / `prCreator` | `agents.allow` / `agents.discover` / `agents.prCreator` |
| `tiers` / `maxStrongPerSession` / `liveCapture` / `strictActual` / `strictTiers` | `models.tiers` / `models.maxStrongPerSession` / `models.liveCapture` / `models.strictActual` / `models.strictTiers` |
| `push` / `statusBase` / `worktreeBackend` / `worktrunkCommand` | `git.push` / `git.statusBase` / `git.worktrees` / `git.worktrunk` |
| `prPush` / `prDraft` / `prCloses` | `pr.push` / `pr.draft` / `pr.closes` |
| `taskBudgetUsd` | `budget.taskUsd` |
| `subRepoRoot` / `worktreePath` / `wikiPath` / `areaRoot` / … | `paths.repos` / `paths.worktree` / `paths.wiki` / `paths.areas` / … |
| `lightMaxTokens` / `deepMinRepos` / `lowNeedsSize` | `sizing.*` |
| `highMinDirs` / `lowMaxFiles` | `complexity.*` |
| `verifyTimeoutMs` | `verify.timeoutMs` |
| `closeWikiLine` | `close.wikiLine` |
| `replyLines` / `mapMaxLines` | `context.replyLines` / `context.mapMaxLines` |
| `sidebar` / `sidebarFooterStatus` / … | `sidebar.enabled` / `sidebar.footerStatus` / … |
| `keyBoard` / `keySidebarOpen` / `keyBoardInstall` / … | `keys.board` / `keys.sidebarOpen` / `keys.boardInstall` / … |

Names that are both a group and a legacy flat flag (`sizing`, `complexity`, `agents`, `sidebar`): a **non-object** value is the flat flag; an **object** is the nested group.

Nullish or non-string `paths.*` values (and nullish feature switches such as `features.init`) fall back to the defaults above, so a bad option cannot abort plugin setup before `/chief-init` registers.

**Strict model defaults:** `models.strictTiers` and `models.strictActual` default to `"refuse"`. Earlier releases defaulted both to `"off"` (warn / record only). To restore that soft behaviour, set both to `"off"` (or `strictActual` to `"flag"` if you still want a needs-decision mark without blocking routes). Fresh setups are not bricked by an empty or not-yet-loaded model list: `strictTiers` only aborts when the list is loaded, a configured tier provider is present, and a required tier still has no live model; `strictActual` treats comparisons as `unknown` when the list is empty so alias normalisation cannot false-positive. `models.liveCapture` now defaults to `true`, so refuse compares the resolve-hook model when the host fires that hook. Set `models.liveCapture` to `false` for the older message and session path. A missing hook, or a hook that never fires, still certifies from those fields and does not refuse on its own.

### Using routing alone

```jsonc
{
  "plugins": [{
    "package": "/path/to/opencode-chief-of-staff",
    "options": {
      "features": {
        "sizing": false,
        "complexity": false,
        "briefs": false,
        "worktrees": false,
        "registerAgents": false,
        "tasks": false,
        "status": false,
        "init": false,
        "areas": false,
        "cloneMissing": false,
        "narrate": false,
        "continuation": false
      },
      "git": { "push": "allow" }
    }
  }]
}
```

Labels then pick the model and nothing else is checked. Add parts back one at a time.

### Your own agents

An agent file with the same name as a registered agent is applied on top of it: the file's description, mode and prompt replace the plugin's; its permission rules are appended after the plugin's (they do not remove them). To use files only, set `features.registerAgents: false` (or flat `agents: false`) and copy `examples/agents/*.md` into `.opencode/agents/`. Those files are generated from the same source as the registered agents.

The plugin never invents or overwrites a user agent file such as `pr.md`. `/chief-init` still writes only `chief`, `scout`, `worker` and `reviewer`, and skips any file that already exists. To let the chief call agents you already keep under `.opencode/agents/` (or in `opencode.jsonc`), use one of:

1. **`agents.map`** — stable bindings, for example `"pr": { "agent": "pr", "work": true }`. The chief starts a description with `[pr] <task-id> …`. The router sets `agent` to `pr`. Optional `model` pins a live model id (refused if missing); else optional `tier` picks a plugin tier; otherwise the agent model wins. Brief / worktree / findings gates apply when `work` is true (or when the key is an `impl` / `review` label). Remap a built-in label the same way (`"impl/high": "senior-worker"`). Narration and the child session title say `via senior-worker (mapped)` (and `· senior-worker (mapped)` in the title) so a label that differs from the agent id stays clear.
2. **`[agent/<name>]` pass-through** — one-off use of an allowlisted id. Same brief and worktree gates as implement by default; the child agent's own model wins. The name must appear in `agents.allow` and/or in discovery (`agents.discover`, default on). Narration and the child title tag it `(pass-through)`.

At startup the plugin soft-checks every `agents.map` target and every `agents.allow` id against `ctx.agent.list()` (the same place tier model warnings surface). A missing id logs a warning once and may appear on the first narrated route; it does not refuse the delegation. A missing pinned `model` does refuse the route. The task record's `agent:` field is what `task_status`, the kanban board and the TUI status strip show.

Chief permissions stay tight: `deny subagent *`, then `allow subagent <id>` only for scout / worker / reviewer, mapped agents, and allowlisted / discovered ids. There is no broad allow.

```jsonc
{
  "plugins": [{
    "package": "/path/to/opencode-chief-of-staff",
    "options": {
      "agents": {
        "map": {
          "pr": { "agent": "pr", "work": true, "model": "openai/gpt-5.3-codex" }
        },
        "allow": ["docs"],
        "discover": true
      }
    }
  }]
}
```

#### AGENTS.md (home and sub-repos)

Custom agents that mutate a sub-repo or open a PR need `work: true` (or an `impl`-like mapped label) so the session is moved into the task worktree before the first model request. That is how the child picks up the sub-repo's `AGENTS.md` and skills — the same path as `[impl]` / `[review]`. Without a move, the child stays in the home repo and only sees the home `AGENTS.md` unless it reads the sub-repo file itself (as scout is told to do).

OpenCode loads global, then every `AGENTS.md` from the session workspace upward. A worktree under `home/repos/...` may still see the home repo's `AGENTS.md` as an ancestor; OpenCode combines files and does not resolve conflicts. `/chief-init` never replaces an existing `AGENTS.md`: it appends a Chief of staff section once. Do not invent a separate AGENTS injection for custom agents — rely on the worktree move plus OpenCode discovery.

## Limits

- The plugin trusts the facts it is given. A chief that lists the wrong files gets the wrong size.
- The reply cap is written into each child's prompt. For a session bound to a task, the `context` hook also trims prior assistant text over `replyLines` and oversized tool results on the outgoing request (not in saved history).
- The push guard matches the command text. It stops an agent pushing by habit; it is not a security boundary. Use branch protection for that.
- `task_worktree` may clone from a recorded pointer (`cloneMissing`). Dependency install runs only when `installDeps` is on (default off). A new worktree fetches `origin` and starts from `origin/<default branch>` unless you pass `base`. If the fetch fails, the worktree is not created and the error includes what git said (a sign-in failure stays visible). It does not quietly branch from the local checkout.
- Clone URLs come only from pointer files. The tool never takes a URL from the caller.
- One task changes one repository. A change across two repos is two tasks.

## What was tested

Ran on OpenCode 2.4.5:

- Stub-host tests for every part that ships (`npm test`): routing, sizing, the complexity rubric, stakes, findings confirmation, briefs, worktrees, post-worktree dependency install (`installDeps`, lockfile detection, refuse on fail), the session move, worktree permission lockdown (and high-stakes ask escalation), the tool gate for a bound child, the `context` hook hand-off (brief excerpt injection, write-tool stripping for review/scout, reply/tool trimming), push deny/ask/allow, task files (including size, complexity, stakes, routed model/tier/agent, a finished review, and cumulative cost/tokens), soft `taskBudgetUsd` with `budget-ok` override, custom `delegate` / `[agent/<name>]` pass-through and discovery (startup warnings for missing mapped / allowlisted ids, `(mapped)` / `(pass-through)` on narration and child titles), `task_open` (slug ids, collisions, titles), `task_status` (title and agent columns), `task_close` / `/chief-close` (gates, wiki fold, `closeWikiLine: false`, deletes, worktree safety), `/chief-init`, the TUI kanban board (column model, agent on cards / status strip, and dialog.show path) and its local-or-global prompt, the TUI sidebar projection (session brief title/goal/checklist, mapped/pass-through tags, spend, child compact view, config switches), `repo_index`, clone-if-missing from a pointer, area grouping on the status board, agent registration, narration on the tool row and the subagent result, the continuation enforcer (idle steers and retry cap), compact `[map]` / `repo_map` (line-cap reject, optional gather navigation note), and each part switched off.
- Type-check against `@opencode/plugin` 2.4.5.
- Local directory install (`plugins: ["/path/to/opencode-chief-of-staff"]`) and `opencode plugin add` from a git URL (verified with a local git remote; the public GitHub URL is the same shape).
- On free hosted stand-in models (not Copilot): four end-to-end chief flows (two small, two large) with size → rate → worktree → brief → implement; both large tasks gathered; every child moved into its nested worktree; brief gate and push refusal seen under OpenCode; three-repo heavy → `[gather/deep]` with label correction; "Already recorded"; out-of-record complexity rejected.
- On a local stand-in model: agent permission rules; plugin-driven session move with sub-repo skill load; push refusal.
- Live OpenCode 2.4.5 with the plugin path and no `.opencode/agents` files: `opencode debug agents` listed `chief`, `scout`, `worker` and `reviewer` with the plugin modes and permission rules; `opencode run --agent chief` completed a reply. A same-name `.opencode/agents/chief.md` replaced the chief's description and prompt and appended its permission rules; a subsequent `run --agent chief` used the file prompt.
- Live OpenCode 2.4.5 for `repo_index` and clone-if-missing against a local bare remote (see the latest package history).

Not run:

- GitHub Copilot models.
- A `[review]` after a task that stayed rated high through to delegation.
- Sibling-layout worktrees.
- Publishing to npm.
- `push: "ask"` under a live OpenCode TUI (stub-host only so far).
- The task panel key or sidebar slots in a live OpenCode TUI (stub-host covers the kanban model, sidebar projection, select fallback, brief, and install prompt; Solid dialog / slot rendering needs a live host).
- End-to-end hosted rerun of `task_status` / `/chief-init` / areas (stub-host covered; live check covered `repo_index` and clone-if-missing only).
- `agents: false` with only example agent files (files-only install path).

## Planned, not built

- First npm publish (the release workflow can publish when `publish` is enabled and `NPM_TOKEN` is set).

## Development

```bash
npm install
npm test           # stub-host tests: no OpenCode server, no model
npm run typecheck
npm run render     # regenerates README.md and examples/agents from the source
```

The package name and repository are set in `package.json` only.

## Releasing

Releases are cut with the **Release** GitHub Actions workflow (Actions → Release → Run workflow). Prefer that over pushing tags by hand.

1. Choose **patch**, **minor** or **major**, optionally enable **dry_run** (prints the next version and notes only), and leave **publish** off unless you intend to publish to npm.
2. The workflow runs `npm ci` and `npm test` (not `typecheck`), bumps `package.json` / `package-lock.json`, re-renders `README.md`, commits `chore: release vX.Y.Z`, creates an annotated `vX.Y.Z` tag, pushes without force, and opens a GitHub Release whose notes are categorised from merged pull-request titles.
3. Pushing an existing annotated `v*.*.*` tag also builds a GitHub Release (package version must already match the tag). It does not bump again and does not publish to npm.

Semver for this plugin:

| Bump | Use when |
| --- | --- |
| **patch** | Bug fixes, docs, tests, internal clean-ups with no behaviour change for existing options. |
| **minor** | Backward-compatible features: new tools, options, agents or defaults that keep old configs working. |
| **major** | Breaking changes: removed or renamed options, changed routing / gate behaviour that callers must adapt to. |

Secrets and repository settings:

| Name | Required | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | Provided by Actions | Commit, tag, push and create the GitHub Release (`contents: write`). |
| `RELEASE_TOKEN` | Optional | PAT or fine-grained token with contents write when branch protection blocks `GITHUB_TOKEN` pushes to `main`. |
| `NPM_TOKEN` | Only for npm | Automation token for the optional publish step (off unless **publish** is true). |

If `main` is protected, allow the release bot to push: either add a ruleset bypass for GitHub Actions / the `RELEASE_TOKEN` actor, or require status checks that the bump commit can satisfy. Do not use force-push; the workflow never force-pushes.

## Licence

MIT. See [LICENSE](LICENSE).
