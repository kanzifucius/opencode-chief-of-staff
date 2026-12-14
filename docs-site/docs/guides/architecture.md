---
title: "Architecture"
description: "How the server and TUI plugins, store, routing, gates, and close fit together."
keywords: ["architecture", "mermaid", "store", "routing", "gates", "close"]
---

OpenCode loads two halves of this package.

- **Server plugin** — `src/index.ts`. Agents, tools, and slash commands. Prompt, tool, idle, and context hooks live in `src/hooks/prompt.ts`, `src/hooks/before.ts`, `src/hooks/idle.ts`, and `src/hooks/context.ts`.
- **TUI plugin** — `src/tui.ts`. Board, sidebar, footer strip, and keybinds. It reads the same store. It does not route or write briefs. The palette install prompt is `src/tui/init-prompt.ts`. It asks the wizard choices with TUI dialogs, previews the file plan, and calls `initAt` only after you confirm. A cancel writes nothing. The toast shows the final report.

Routing is always on. Every other part is a feature flag on the flattened config. Group maps and the boolean and path coercion lists come from `src/config/schema.ts`.

## Components

``` mermaid
flowchart TB
  OC[OpenCode V2 host]
  OC --> Server["src/index.ts server plugin"]
  OC --> TUI["src/tui.ts TUI plugin"]
  Server --> Home["findHome and resolveStateDir"]
  Home --> Store["openStore"]
  Server --> Cfg["resolveConfig"]
  Cfg --> Agents["chief, scout, worker, reviewer, pr-creator"]
  Agents --> PromptFiles["templates/prompts filled by src/templates.ts"]
  Cfg --> Tools["plugin tools"]
  Cfg --> Cmds["/profile, /chief-init, /chief-close, /chief-close-brief, /chief"]
  Server --> Hooks["execute.before, session.prompt, idle, context"]
  TUI --> Store
  Store --> Files["home / stateDir"]
```

A session moved into a sub-repo worktree gets a second plugin instance whose directory is the worktree. Both instances register agents, guards, and tools, so a child in the worktree can call `task_pr`. Only the instance whose directory is the home repo routes `subagent` calls and runs the chief write gate.

Agent prompts and the review-axis prompts are filled from `templates/prompts/` by `renderTemplate` in `src/templates.ts`. Flag branches stay in `src/agents/prompts.ts` and `src/policy/review.ts` and choose which template to include. Tool descriptions and router hand-off notes are filled from `templates/tools/` and `templates/handoff/`. `scripts/render.mjs` writes `examples/agents/*.md` from that same filler. Refusal strings stay in the modules that throw them.

## State and storage

Working state lives under `<stateDir>/` in the home repo. Default is `.chief/`. If `paths.stateDir` is unset and a legacy `state/` folder already exists, that folder is kept. There is no rename migration.

``` mermaid
erDiagram
  SessionBrief ||--o{ TaskFile : brief_session
  SessionBrief ||--o| SessionSpec : spec.md
  TaskFile ||--o| Worktree : worktrees/id.json
  TaskFile ||--o| Report : reports/id.md
  TaskFile ||--o{ AxisReport : reports/id-axis.md
  TaskFile }o--o{ TaskFile : blockedBy
```

| Path | What it holds |
| --- | --- |
| `<stateDir>/sessions/<key>/brief.md` | Session brief and generated checklist |
| `<stateDir>/sessions/<key>/brief.md.bak` | Copy of a legacy unmarked brief. Checklist sync writes it once, before it rewrites `## Tasks`. `brief_close` removes it when the folder moves to archive. |
| `<stateDir>/sessions/<key>/spec.md` | Spec written by `spec_write` |
| `<stateDir>/sessions/<key>/tasks/<id>.md` | Task record for a bound task |
| `<stateDir>/sessions/_unbound/` | Tasks opened with no brief, and unbound legacy briefs |
| `<stateDir>/archive/<key>/` | A closed brief's folder, moved whole by `brief_close` |
| `<stateDir>/index/<id>` | The folder that holds that task, so one id is found with one read |
| `<stateDir>/layout.json` | Layout version. Version 2 is the folder layout. |
| `<stateDir>/sessions/_template.md` | Copied by `/chief-init` from `templates/init/session-brief.md` |
| `<stateDir>/sessions/<key>/briefs/<id>.md` | Legacy per-task brief, dual-read only |
| `<stateDir>/sessions/<key>/reports/<id>.md` | Latest child report for the task. A `[pr]` report writes `pr_status` and leaves implementation `status` unchanged. |
| `<stateDir>/sessions/<key>/reports/<id>-standards.md` and `<id>-spec.md` | Review-axis reports |
| `<stateDir>/sessions/<key>/reports/<id>-pr.md` | Pull request body written by `task_pr` on `dryRun`, or when no host tool can create the request. `task_close` deletes it with the other per-task files. |
| `<stateDir>/sessions/<key>/worktrees/<id>.json` | Worktree record |
| `<stateDir>/profiles/<session-id>.json` | Session profile override from `/profile` |
| `<stateDir>/history/` | Terminal task records written by `task_close` before cleanup |
| `<stateDir>/closures/<id>.json` | Close journal so a retry can resume after an interruption |
| `<stateDir>/runs/` and `<stateDir>/run-sessions/` | Delegated run records and the child-session index |
| `<stateDir>/locks/<id>` | Per-task write lock |

Committed, outside the state folder: `paths.wiki/closed-tasks.md`, `paths.wiki/decisions.md`, `paths.wiki/terms.md`, `paths.wiki/maps/<repo>.md`, and `paths.areas/*.md`. `brief_close` appends the last two from the session brief.

Tasks are the checklist source of truth. The block between `<!-- chief:tasks:begin -->` and `<!-- chief:tasks:end -->` is regenerated from task records.

In memory only: pending jobs keyed by `Ref:`, bound jobs by child session, continuation steers, and live models when `models.liveCapture` is on.

## Chief, scout, worker, reviewer

``` mermaid
sequenceDiagram
  participant User
  participant Chief
  participant Scout
  participant Worker
  participant Reviewer
  User->>Chief: start as chief
  Chief->>Chief: brief_ensure, task_open, task_size
  opt heavy task
    Chief->>Scout: [gather] or [gather/deep]
    Scout-->>Chief: paths, findings, ruled out
  end
  Chief->>Chief: task_worktree
  Chief->>Worker: [impl] id
  Note over Worker: moved into the worktree
  Worker-->>Chief: short reply plus report
  Chief->>Reviewer: [review] id, fresh session
  Reviewer-->>Chief: verdict and findings
  Chief->>Chief: task_findings, task_verify, task_pr, task_close
```

Gather children are not moved. They read across repos and reply to the chief.

## Routing

``` mermaid
flowchart TD
  Call["Chief subagent call"] --> Home{"Home instance?"}
  Home -->|no| Skip["Worktree instance does not route"]
  Home -->|yes| Drop["Delete caller model"]
  Drop --> Label{"New call or follow-up with a label?"}
  Label -->|follow-up, no label| Keep["Keep child model"]
  Label -->|yes| Parse["Parse class label and task id"]
  Parse --> Gates["Label, frontier, size, gather, seams, prototype, bug loop, findings, install, budget, mismatch"]
  Gates -->|refuse| Refuse["Throw. Named next action. No force."]
  Gates -->|pass| Profile["Role model from the active profile"]
  Profile --> Record["Write model and route onto the task"]
  Record --> Child["Child starts. Ref binds the job."]
```

A mapped `agents.map` pin still wins and still fails closed when that model is missing. A mapped custom label such as `[azdo]` is a class label. Pass-through `[agent/<name>]` leaves the agent model alone. Profile routing warns, and does not refuse, when the chief session model disagrees with the profile chief on `[lookup]`, `[size]`, or `[map]`.

The home router is `src/routing/router.ts`. It calls label resolution in `src/routing/labels.ts`, the ordered gates in `src/routing/gates.ts`, hand-off notes in `src/routing/notes.ts`, and model selection in `src/routing/model.ts`.

The profile picker looks up a listed model in `src/routing/model-list.ts`. After a route, the task `tier` field stores the profile role (`scout`, `worker`, `reviewer`, or `prCreator`).

Session briefs are split across `src/store/session-codec.ts`, `src/store/session-checklist.ts`, `src/store/session-tools.ts`, and `src/store/session-close.ts`. `src/store/sessions.ts` re-exports that surface. Importing it still registers checklist sync when a task is written.

`/chief-init` keeps the command in `src/init/command.ts`. The wizard forms are `src/init/wizard.ts`. The home skeleton is `src/init/skeleton.ts`. Agent files and the permission write are `src/init/agents.ts`. The file plan is `src/init/plan.ts`. Progress notices go through `ctx.session.synthetic` with a description and `resume: false`. The server plugin has no toast API. The TUI shortcut uses the same planner and reuses those writers after the confirm dialog.

## Gates

Brief readiness (Goal, Scope, and a runnable `Done when:`) is decided in `src/policy/brief.ts`. The board shows those gaps. Routing and `task_open` refuse from the same check.

A routing refusal has no `force` escape. `force` appears on `task_close`, `/chief-close`, `brief_close`, `/chief-close-brief`, and `task_pr`. Those tools run after the child has already been routed. Force never means skip everything. Dirty or unmerged worktrees stay refused. A squash merge counts as merged when the clean worktree's tree is already on the base. When the task records a pull request, a merged request counts as landed even if the local tree has moved or the local branch is missing. An open request, a request closed without merging, or a failed lookup still refuses. A throwaway prototype still cannot open a pull request.

``` mermaid
flowchart TD
  Open[task_open] --> Grill{features.grill?}
  Grill -->|on, unmarked| R1[Refuse: brief_grill]
  Grill -->|ok| Spec{second task and features.spec?}
  Spec -->|missing spec or tickets| R2[Refuse: spec_write or ticket_approve]
  Spec -->|ok| Run[Size, worktree, implement]
  Run --> ImplGate{implement gates}
  ImplGate -->|blocker, seams, prototype, bug, size, brief| R3[Refuse]
  ImplGate -->|ok| Review[Review and findings]
  Review --> Close[task_close]
  Close --> Dirty{dirty or unmerged?}
  Dirty -->|yes| R4[Refuse]
  Dirty -->|no| Done[Delete per-task state]
```

See [Troubleshooting](../reference/troubleshooting.md) for the next action each common refusal names.

## Close

``` mermaid
stateDiagram-v2
  [*] --> Gated: task_close
  Gated --> Refuse: status, review, findings, verify, or worktree
  Gated --> Wiki: gates passed
  Wiki --> Checklist: check off session checklist
  Checklist --> Delete: delete legacy brief, reports including id-pr.md, task, worktree json
  Delete --> [*]
  [*] --> Retro: brief_close
  Retro --> Archive: status closed, file kept, checklist bak removed
  Archive --> [*]
```

`src/policy/finish.ts` decides when review and verify are required. `task_close` and `task_pr` require a finished review and a passing verify on every task. Idle status and `task_status` use the same review rule. `task_pr` uses those review, findings, and verify checks. A blocked `[pr]` report does not make a finished task blocked. `force` skips done and verify on close. It does not skip review, findings, or worktree safety.

`brief_close` sets `status: closed`, keeps the brief, and moves `sessions/<key>/` to `archive/<key>/`. It removes `brief.md.bak` when that checklist backup exists. A store that still has the flat layout refuses task tools until `state_migrate` or `/chief-init` moves it. Open checklist tasks refuse unless `force`. `close.retro` is on by default, so a missing `Retro:` line also refuses unless `force`. Set `close.retro` to `false` to archive without that line. A refused close leaves the backup. Before the archive, it copies settled decisions and `## Terms` into the wiki. A second close leaves those lines unchanged. Task close does not require a retro. Closing the last task does not archive the brief. `task_close` deletes `reports/<id>-pr.md` with the other per-task files, and only after the worktree gates pass.

## The session move

When a task has a worktree, each new implement and review child is moved into it before the first model request. After a successful move, session permission rules deny edits under the home checkout and allow the worktree, when the host exposes `session.update`. A child bound to a worktree that is still elsewhere can call only `opencode_session_move`. In the home repo, `opencode_worktree_create` is refused: from there it would make a worktree of the home repo.

When stakes are high, shell and edit escalate from allow to ask, if the host exposes `permission.hook("evaluate")`. Missing hooks fail soft.
