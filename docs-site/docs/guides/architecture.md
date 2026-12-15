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
  Cfg --> Cmds["/profile, /chief-init, /chief-check, /chief-explain, /chief-history, /chief-doctor, /chief-resume, /chief-recover, /chief-close, /chief-close-brief, /chief"]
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
| `<stateDir>/events/<eventId>.json` | Immutable lifecycle, routing, or review event. Interrupted `.tmp` files are ignored. `features.historyDays` can remove old events; run records and terminal archives stay. `/chief-history` reads events and archives for one task and does not write them. |
| `<stateDir>/runs/<ref>.json` | One delegated run: task, agent, requested and actual model, timestamps, outcome, report, and spend. Retries and parallel runs each keep their own file. |
| `<stateDir>/run-sessions/<hash>.json` | Child session index back to that run. |
| `<stateDir>/closures/<id>.json` | Closure journal for one task generation: validated, archive, worktree, wiki, checklist, then cleanup. |
| `<stateDir>/history/<key>.json` | Terminal task archive. A reused id keeps a separate generation. |
| `<stateDir>/locks/<id>` | Per-task write lock |

Committed, outside the state folder: `paths.wiki/closed-tasks.md`, `paths.wiki/decisions.md`, `paths.wiki/terms.md`, `paths.wiki/maps/<repo>.md`, and `paths.areas/*.md`. `brief_close` appends the last two from the session brief.

Tasks are the checklist source of truth. The block between `<!-- chief:tasks:begin -->` and `<!-- chief:tasks:end -->` is regenerated from task records.

## Project reconciliation

`reconcileProject` in `src/store/reconcile.ts` reads runs, tasks, worktrees, reports, closure journals, dependencies, and checklists. It returns findings and does not write, delete, or repair. `/chief-doctor` calls that function and groups the findings by urgency: Now for an interrupted close, Soon for a worktree, dependency, or checklist recovery, and Later for an orphaned record. A consistent project is one line. `/chief-doctor` does not repair. `/chief-recover` applies the remedies.

A finding has a category (`run`, `task`, `worktree`, `report`, `closure`, `dependency`, or `checklist`) and a remedy (`resume-closure`, `rebuild-checklist`, `reassociate-worktree`, `resolve-orphan`, or `reconcile-dependency`). The summary names the records and the recovery. Live work is not a finding. A queued, running, blocked, needs-decision, in-review, or done task stays healthy while the records agree. So does an unfinished run, a pending `blockedBy` edge, an open checklist entry that matches its task, and a worktree that matches the task. A closure journal for an older generation of the same id is ignored, which is the same rule as `task_close`.

While `locks/<id>` exists, findings for that id are omitted. A close that still holds the lock is not reported as interrupted. A lock left by a crash hides that id until the lock directory is removed.

`/chief-resume` calls `recommendContinuation` in `src/store/resume.ts`. That function reads open session briefs (or one named brief), terminal archives from `listTaskHistory`, workflow events, and the `reconcileProject` findings. It reconstructs the goal, decisions, completed attempts, interrupted attempts, and ready work, then recommends continuation. Completed and closed attempts are not started again. An interrupted close is recommended as resuming that close. The function does not attach a chat, write, or repair.

`/chief-recover` calls `recoverProject` in `src/store/recover.ts`. That function reads `reconcileProject` and applies the remedies. The order is worktree, closure, dependency, checklist, then orphan. Closure resume calls `task_close`. Checklist rebuild calls `syncSessionChecklist`. A second pass writes nothing that the first pass already settled. A change that would drop a directory, a report, an unreadable file, a cycle, or an unfinished blocker is summarised and left in place. A misnamed worktree record is not moved while an interrupted close still owns that task, and it is not moved when the task file is already gone. `/chief-doctor` and `/chief-resume` stay read-only.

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

`/chief-init` keeps the command in `src/init/command.ts`. With no flags it prompts the model to ask in chat, then the only write is the same command with `--no-ask` and the chosen flags. The TUI dialog choices stay in `src/init/wizard.ts`. The home skeleton is `src/init/skeleton.ts`. Agent files and the permission write are `src/init/agents.ts`. The file plan is `src/init/plan.ts`. Progress notices go through `ctx.session.synthetic` with a description and `resume: false`. The server plugin has no toast API. The TUI shortcut uses the same planner and reuses those writers after the confirm dialog.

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

When a task has a worktree, each new implement and review child is moved into it before the first model request. After a successful move, session permission rules deny edits under the home checkout and allow the worktree, when the host exposes `session.update`. An axis reviewer is different: those rules deny the worktree as well and allow only its report file. The context hook leaves `write` on that request and still removes `edit`, `patch`, `apply_patch`, and `multiedit`. The tool hook refuses a reviewer write that is not `write` aimed at that report. A reviewer with no report file still loses every write tool. A child bound to a worktree that is still elsewhere can call only `opencode_session_move`. In the home repo, `opencode_worktree_create` is refused: from there it would make a worktree of the home repo.

When stakes are high, shell and edit escalate from allow to ask, if the host exposes `permission.hook("evaluate")`. The axis report stays allowed. Missing hooks fail soft.
