---
title: "Tools"
description: "Every plugin tool, what it does, and when it is registered."
keywords: ["tools", "task_open", "session_start", "task_close"]
---

## Chief-only tools

Delegated agents (`scout`, `worker`, `reviewer`, `pr-creator`) are refused on every tool except the few they need. The chief-only tools are `task_open`, `session_start`, `session_decide`, `session_close`, `spec_write`, `ticket_draft`, `ticket_approve`, `task_findings`, `task_worktree`, `task_close` and `repo_clone`. Delegates keep these: `task_submit` (all four), `task_verify` (reviewer, pr-creator), `task_pr` (pr-creator), `repo_map` (scout), and `task_status` and `repo_index` (all four). `task_pr` takes a `force` flag that skips the review, findings and verify gates, so ask the user before passing it. A refused call tells the agent to report with `task_submit`.

**Safety limits.** Git and other subprocesses time out after 120 seconds and run with `GIT_TERMINAL_PROMPT=0`, so a missing credential fails instead of hanging. A lock left by a stopped process is reclaimed after 5 minutes. `task_pr` refuses to push the configured `git.statusBase` as well as `main` and `master`. If the worktree lockdown cannot be applied, it fails closed rather than leaving the child unrestricted. Task state is stored as typed columns in `chief.sqlite`, and the markdown task file is only a view that is never read back, so text in a title, Done when or AC cannot change any state.

## Check completion readiness

Run `/chief check <task-id>` to see criteria, reported checks, review verdicts, findings and the next action. It applies the same completion and worktree checks as `/chief-close` without changing files. Close checks again when you run it.

An active task takes precedence over an older task with the same ID. Otherwise the command shows the latest archived outcome and retained evidence. Older archives may lack criteria or checks.

Tools register on the home-repo plugin instance and on each worktree instance that can find the home store. A child moved into a worktree is served by that instance, so `pr-creator` can call `task_pr` from there. Routing stays on the home instance.

Every plugin tool, including `task_verify` and `task_pr`, is a direct tool. Agents call them by name. They are not Code Mode catalog tools. At startup the plugin warns once if a mapped `pr-creator` or `[pr]` target cannot reach `task_pr` or `task_verify` that way.

Each tool updates the row title while it runs.

## `task_submit`

Optional `checks` record agent claims for this task and run. For example, `[{"kind":"tests","name":"npm test","outcome":"failed"}]`. Use `tests`, `types`, `criterion`, `review`, `revision` or `manual` and either `passed` or `failed`. Keep the name stable across attempts.

To require independent verification, set `task_open.ac` to one line such as `@criteria: SAVE: saves changes | READ: loads changes`. Use unique stable IDs starting with a letter, then letters, digits, underscores or hyphens. Plain text keeps its previous behaviour.

The latest successful `[review/spec]` or combined `[review]` must report every item together, for example `{"kind":"criterion","name":"SAVE: saves changes","outcome":"passed"}`. Copy the entire trimmed item exactly and describe the verification in `evidence`. These are reviewer reports, not observed tests. Implementation and standards checks cannot substitute. Reordering preserves matches; editing an item requires fresh evidence for it. New work clears review evidence. `task_status` lists pending IDs. Configured completion checks still apply.

When `task_submit` omits `checks`, a passing `[review/spec]` or `[review]` still records them. Mark each item on its own line, with `passed` or `failed` after the full `ID: text` (a following line that is only `passed`, `failed`, or `Outcome: passed` also counts). A stale review, a worktree mismatch, or any verdict other than passed leaves that copy empty, so the criteria stay pending.

The host separately records the revision captured at review start and the resulting axis verdict. A reported check cannot supply a host observation. Evidence matching distinguishes missing checks from failures; a conflicting failure prevents success for the same source, kind and name within a run. Free text remains available but does not prove success. Checks are optional by default.

#### Completion requirements

Set `completion.requirements` in the plugin options. For example:

```json
{
  "completion": {
    "requirements": {
      "implementation": { "low": [{ "kind": "tests", "name": "unit" }], "high": [{ "kind": "types", "name": "typecheck" }] },
      "bug": { "low": [{ "kind": "tests", "name": "regression" }] },
      "research": { "low": [{ "kind": "criterion", "name": "sources" }] },
      "documentation": { "low": [{ "kind": "manual", "name": "links" }] },
      "design": { "high": [{ "kind": "criterion", "name": "alternatives" }] },
      "review": { "low": [{ "kind": "criterion", "name": "scope" }] }
    }
  }
}
```

Both the `low` and `high` check lists apply to every run. Implementation covers `impl` and `escalate`; a bug uses `bug` instead. Research covers `lookup` and `research`. Use mapped labels `docs` or `documentation`, and `design` for specialist work. Each review axis must supply its own checks.

Give the worker the exact names in the task slice. Missing or failed reported checks prevent done, normal PR creation and completed closure. Repeat the indicated delegation with passing `task_submit` checks. The latest tracked run per category replaces earlier evidence; new work clears review evidence. Legacy records without tracked completion runs retain their existing gates. Review verdicts and `task_verify` remain separate requirements.

A routed child can call `task_submit` once before idle with its `task`, `status` (`done`, `blocked` or `needs-decision`), `summary`, `evidence`, `changedFiles` and `issues`. The last three are arrays of non-blank single-line strings; use `[]` when there are none. Keep the summary to one line.

The caller's session selects the run. Submission replaces its Markdown report (including a dedicated review-axis report where configured). Retrying the same result is harmless; conflicting results and first submissions after completion are refused. At idle the saved result takes precedence over Markdown and the usual review and verification gates apply. Without a submission, idle still reads the task report.

## Task explanation

`/chief explain <task-id>` explains one active or archived task. It shows `blockedBy` edges, the review and verify rules that already gate close and routing, and the session profile, route profile, and next profile after a failed verify. It recommends one next action from those facts. An active file takes precedence over an archive. The command does not write state. See [Commands](commands.md).

## Task history

After safety checks and before cleanup, `task_close` saves a history record in `chief.sqlite` with the task's title, Done when, outcome and pull request URL; `session_close` reads it. `terminal` defaults to `completed`, or `abandoned` with `force`. You can specify `cancelled`, `abandoned` or `superseded`; unfinished work still requires `force`, which cannot record completion. `outcome` remains free text.

Use `listTaskHistory(store, optionalTaskId)` from `src/store/history.ts` for newest-first records, including reused IDs. Records include the task revision (SHA-256 of the stored row), closure time and available session, review, spend and worktree commit details. History stays off the active board. If cleanup fails, the active task can still appear; retrying the same unchanged file preserves the first record.

## Project reconciliation

`reconcileProject(store)` in `src/store/reconcile.ts` compares runs, tasks, worktrees, reports, closure journals, `blockedBy` edges, and session checklists. It returns `{ consistent, findings }`. `consistent` is true when nothing disagreed. Each finding has a `category`, a `remedy`, and a `summary`. Optional `task`, `runId`, and `session` name the record.

The remedies are `resume-closure`, `rebuild-checklist`, `reassociate-worktree`, `resolve-orphan`, and `reconcile-dependency`. They name the recovery. The function does not run it. `/chief recover` does.

These are not inconsistencies: a task that is queued, running, blocked, needs-decision, in-review, or done; an unfinished run, and a run whose report file is gone (a report is an artefact, not state); a pending blocker; a blocker that is done or archived as completed; an open checklist line that matches the task; a closed checklist line whose task file has gone; and a worktree record that matches the task and is on disk. A missing or mismatched worktree, an interrupted closure, a dependency cycle, a missing or unsuccessful dependency, and a checklist that has drifted are findings. A held `task:<id>` lock hides that task, so a live close is not classified as interrupted.

## Chief doctor

`/chief doctor` calls `reconcileProject` and prints the findings grouped by urgency. It takes no arguments. A consistent project replies `Project is consistent. No recovery actions.` Otherwise the reply counts the recovery actions, says nothing was changed, and lists **Now**, **Soon**, and **Later**. Empty groups are omitted. Now is `resume-closure`. Soon is `reassociate-worktree`, then `reconcile-dependency`, then `rebuild-checklist`. Later is `resolve-orphan`. Each line is the finding summary. Extra arguments are refused before the comparison. The command does not write, delete, or repair. See [Commands](commands.md).

## Chief recover

`/chief recover` applies the remedies `reconcileProject` names. `recoverProject(store, request, resumeClose)` in `src/store/recover.ts` is the function. It calls `reconcileProject` again after the pass and reports how many findings remain. It does not choose the next task to start.

With no argument, the pass runs worktree reassociation, closure resume, dependency reconciliation, checklist rebuild, and orphan resolution, in that order. Pass `worktree`, `closure`, `dependency`, `checklist`, or `orphan` to run one, plus an optional task id. The reply has one group per action. Each line says what was applied, what was left in place, or what was already settled.

Checklist rebuild calls `syncSessionChecklist`. Problem, solution, decisions, and other text outside the checklist markers stay. A closed ledger line whose task file is gone stays. Closure resume calls `task_close` with the journal's own outcome. When `task_close` refuses, the journal and the task file stay, and the summary includes the refusal. Worktree recovery points the task and the record at the directory that is on disk and records an existing directory as adopted (`created: false`). A record stays where it is while an interrupted close still owns that task, so the close still sees the binding it recorded. It does not delete a directory. A shared path, or two directories that both exist, is left for a decision. Orphan recovery removes a run, a session index, a worktree record, or an early closure journal when the thing it points at is already gone. A report file and a worktree directory that is still present are kept. Dependency recovery drops a `blockedBy` edge only when the blocker is already completed on another session. A cycle, a missing blocker, and a cancelled, abandoned, or superseded blocker stay.

A second pass writes nothing the first pass already settled. Repeating a skip leaves the same bytes in place. Flags are refused before the comparison. `/chief doctor` stays read-only. `/chief recover` is not an alias. See [Commands](commands.md).

## Always registered

Task updates are atomic per task: a writer that loses a race rederives its change from the fresh row, so concurrent updates are not lost. Checklist regeneration runs one writer at a time and rereads the session and task rows. Keep manual notes outside the generated checklist markers.

| Tool | What it does |
| --- | --- |
| `task_open` | Opens a task and allocates a stable readable id from `title`. Optional `workItem` prefix and explicit `task`. Requires runnable `doneWhen` and non-empty `ac`. A leading `Done when:` on `doneWhen` is stripped before the value is stored, so the checklist keeps one prefix. Optional `blockedBy`, `seams`, and `kind: bug`. A `stakes` argument is accepted and ignored. Every task belongs to a session: when the calling chat has none, `task_open` starts one from the task title (once per chat), then sets `session_key` and regenerates the checklist. With no chat and no `session` it is refused. Unknown blocker ids, a blocker on another session, and a cycle are refused. When `features.grill` is on, a chief-session open refuses until the session is confirmed or skipped. When `features.spec` is on, a second task refuses until the spec exists with a Testing decisions seam. Use it for a single task; `ticket_approve` opens the tasks of a breakdown. |
| `task_findings` | Supply only `task` to list individual findings. Resolve one with `findingId` and `resolution` (`fixed` or `exception`, which requires a non-blank `reason`). Separately records `confirmed` (with citations), `not-reproduced`, or `none`. Required after a review before `[escalate]` or a repair implement. Both axes must finish first. A confirmed finding then needs `file:line` plus the standard name, or the AC sentence. Optional `axis` is `standards` or `spec`. |
| `task_verify` | Runs this task's Done when commands in the worktree and records `pass` or `fail`. A command that exits 0 and reports that it ran no checks, for example `nothing to run`, is refused and is not recorded as `pass`. Timeout is `verify.timeoutMs`. Verify does not mark the task done. In profile routing a later implement or escalate can move to the next profile after a fail. |
| `task_pr` | Opens a pull request ready for review. Set `pr.draft` to `true` to create a draft, or pass `ready` to stay ready for review when that flag is on. Also refuses dirty trees, default-branch push, force-push, pending findings, unfinished required review, a missing required verify pass, and a status that is not ready, unless `force`. Ask the user before you pass `force`. If the task is `needs-decision`, settle the decision, call `task_status`, then call `task_pr` again. It checks those gates, not a later `[pr]` report. A `[pr]` child may call it while that step is open. Pushes via `pr.push`. It then asks `gh`, `az`, and `glab` which one can see this remote. The host only chooses the order: GitHub tries `gh` first, Azure DevOps tries `az` first, and GitLab tries `glab` first. The first tool that can see the remote creates the pull request. If none can, it writes the body under `<stateDir>/reports/<id>-pr.md` and returns a create link when the host is known. Bitbucket has no official create command. `dryRun` writes the body and skips the push and the create. The detect step only asks whether a tool can see the remote. When `pr.push` is `"ask"`, the tool uses the caller session, an optional `session` argument, the task's bound session, or the session. After it opens or attaches a PR, the task stays open until the branch is merged. Call `task_close` only after that merge. |
| `repo_map` | Writes a compact sub-repo map to `paths.wiki/maps/<repo>.md`. Refuses over `context.mapMaxLines`. Used after scout `[map] <repo>`. |
| `task_close` | Closes a finished task. After `task_pr` opens a PR, the task stays open until the branch is merged. Removes the worktree when safe, checks the session checklist off, then deletes the task reports (`reports/<id>.md`, `reports/<id>-standards.md`, `reports/<id>-spec.md`, and `reports/<id>-pr.md`), the task row and its markdown view, and the worktree row. Writes no wiki line; `session_close` logs the closed task. Refuses if not done (unless `force`), if a required review is unfinished, if findings are pending, if required verify has not passed, or if the worktree is dirty or unmerged. A squash merge counts as merged when the clean worktree's tree is already on the base. When the task records a pull request from `task_pr`, close looks up that request with `gh`, `az`, or `glab`. A merged request counts as landed even if the local tree has moved or the local branch is missing. An open request, a request closed without merging, or a lookup that fails still refuses, and the reply says why. A refused close leaves those files in place. A reopen needs a new task id. Pass `worktreeOnly` to remove only the task's worktree and keep the task open (refuses uncommitted changes; deletes the branch only if it is merged). |

## Sessions (`features.sessions`)

The session is one file, `<stateDir>/sessions/<key>/spec.md`. The session record (key, slug, chat ids, status, grill state, decisions, the spec gate, the ticket draft, the retro and the checklist ledger) lives in the `sessions` table of `chief.sqlite` and is never parsed back from the file. The file is a readable view and holds `## Problem`, `## Solution`, `## Decisions`, the sections `spec_write` fills, and the checklist between the `chief:tasks` markers, which is generated from task records. There is no separate brief file. With `features.sessions` off the plugin is routing-only: no session file, no grill or spec gate. `task_open` still starts a session for the chat, since every task belongs to one.

| Tool | What it does |
| --- | --- |
| `session_start` | Creates or loads a session for the current chief session. Idempotent for that chat. Optional `title`, durable `slug`, and `problem` / `solution` (fill empty sections only). The same slug from a later chat attaches instead of starting fresh. `resume: true` attaches to an existing open session (by `slug`, or the latest) and never creates one. |
| `session_close` | Marks the session closed, keeps the file, and moves `sessions/<key>/` to `archive/<key>/`. Refuses while checklist tasks are still open unless `force`. When `close.retro` is on, also refuses until a `Retro:` line is recorded. Pass `retro` (one proposal) or `retroNone` (a reason) on the call to record it. `force` archives and reports that the retro was skipped. Copies settled `session_decide` lines into `paths.wiki/decisions.md` and any `## Terms` into `paths.wiki/GLOSSARY.md`. Each line is dated. A claim about code cites `repo@commit` for the merged task commit, or the branch head if that branch is still present. Does not copy the session transcript. A second close does not duplicate a line already written. It also appends one block to `paths.wiki/closed-tasks.md`, headed by the session title and date, listing the session's closed tasks (title, Done when, outcome, pull request URL); a second close does not repeat it. With nothing to write (no decisions, terms or closed tasks), the wiki write is skipped. |
| `session_decide` | Appends `D<n>: <question>. <answer>. <date>.` under `## Decisions`, outside the generated task markers. Pass `grill: confirmed` or `grill: skipped` plus a one-line `reason` to mark the grill, alone or with the last decision. Confirmed is refused when `## Decisions` is empty unless the reason says there was nothing to decide. Skipped requires a reason. Optional `term` plus `definition` add a line under `## Terms` and write `GLOSSARY.md` in `paths.wiki` at once. Optional `adr: true` writes the decision as `adr/NNNN-slug.md` in `paths.wiki` at once. Close-time copying skips what is already there.  |

## Spec and tickets (`features.workflow` full)

| Tool | What it does |
| --- | --- |
| `spec_write` | Writes `<stateDir>/sessions/<key>/spec.md` with Problem, Solution, Implementation decisions, Testing decisions, and Out of scope. Fills those sections of the session spec in place and keeps Decisions and the checklist, and sets the spec gate in the session record. A `Seam:` line typed into the file does not satisfy the gate. Collects seams already on the session's tasks. Does not read the repo and does not run git. Refuses when `features.grill` is also on and the grill is not confirmed or skipped. |
| `ticket_draft` | Stores a proposed ticket list under `## Tickets`, one `NN-slug` block each: `title`, `whatToBuild`, `blockedBy` (ticket ids or titles, or open task ids), `ac` and a runnable `doneWhen`. Does not open tasks. A new draft is unapproved until `ticket_approve`. Same grill refusal as `spec_write`. |
| `ticket_approve` | Marks the last ticket draft approved and opens every ticket as a task, in blocker order, with `blockedBy` wired to the new task ids. Needs the spec seam. Writes `Status: open: <task>` back to each ticket, so a re-run opens only tickets without a task. Refuses when there is no draft. A task does not start while a blocker is not done. |

## Worktrees, status, areas

| Tool | Flag | What it does |
| --- | --- | --- |
| `task_worktree` | `features.worktrees` | Creates the worktree, or adopts an existing one, and records it. One task per worktree. Always fetches `origin` and branches from `origin/<git.statusBase>` (default `origin/main`). An optional `base` may only name that status branch. With areas and `cloneMissing`, clones a missing repo from the area-file URL only. Per-repo `settings.branchTemplate` overrides the plugin template. With `git.worktrees` `"worktrunk"`, ensures every known clone has a Worktrunk `copy-ignored` post-start hook and runs `wt step copy-ignored` after a create (agent switches keep `--no-hooks`). With `installDeps` on, installs dependencies and records pass or fail. |
| `task_status` | always | Refreshes each task from git and from the state stored on the task row. Writes the task rows (and their markdown views) and prints id, title, status, agent, `session_key`, the session path `sessions/<key>/spec.md`, and `pr_url` when set. A `[pr]` submission does not change implementation `status`. Its claimed status is stored as `pr_status`. A full refresh prints `Ready:` with open tasks whose blockers are done or archived as completed. Groups by area when area files exist. |
| `repo_index` | `features.areas` | Lists areas, lists an area's repos, or resolves one repo by name, with each area summary and repo `purpose:` line. Does not clone (`repo_clone` does). Includes a reformat instruction when an area file is still in the old loose format. |
| `repo_clone` | `features.areas` | Clones every missing sub-repo named in the area files, or only one area or repo (`target`). Leaves existing folders alone and reports ones that are not git repos or whose origin differs from the pointer. Skips example clone URLs. `dryRun` lists what it would clone. Lists git folders under the repos root that no area names, with draft YAML. Same as `/chief clone`. |

### Dependency outcomes

`task_status` and board cards show each `blockedBy` outcome. On the same session, an active task takes precedence over earlier uses of its ID: `done` counts as completed and every other status is pending. Otherwise the latest history record applies. Only `completed` satisfies an edge. A forced close defaults to `abandoned`; `cancelled` and `superseded` also keep dependants waiting. Use a fresh ID for unrelated work.

`task_open` accepts pending and completed dependencies. A missing record is not proof of success: legacy closes deleted the task without keeping history. Check the old session, reports or merge evidence before restoring a record or correcting `blockedBy` on the dependent task. Replace unsuccessful dependencies with the intended task ID.

## Delegated run history

Each fresh delegation carrying a `Ref: cos-…` writes `runs/<ref>.json` under the state directory. The record links the task, parent, agent, label and requested model to the child session, actual model, report path and presence, outcome and cumulative session spend when available. `run-sessions/` indexes child sessions across plugin restarts and worktree moves. Parallel reviews and fresh retries keep separate records.

The same steps append an immutable event under `events/`, with the actor, task, run and reasons. `features.historyDays` can remove old events. Run records and terminal task archives stay. See [Workflow history](configuration.md#workflow-history).

Compare `routedAt`, `startedAt` and `finishedAt` to locate a possible interruption: a missing start means no child bound, and a missing finish means no final idle was recorded. Check whether the child is still active. A failed move or a missing required implementation report at final idle records `interrupted`. Replayed prompts and subsequent idles increment duplicate counters; later spend replaces the session total. Once a run finishes, repeated idle events preserve its model certification and review decisions. Continuation uses the saved task status.

## Task lifecycle

Opening creates a `queued` task. Delegating work (including changes after review or a decision) sets `running`; delegating review sets `in-review`. PR runs preserve task status.

The workflow evaluates task updates, child reports and close requests before writing state. A refused close leaves the task active and tells you which action to take next.

Task files retain `execution` beneath an `intervention` or active review (`assurance`). The board shows one `status`: a block or decision first, then active review, otherwise execution. Clearing the intervention reveals the underlying state. Delivery uses `pr_status` and PR metadata independently. Older files load from `status`; where a pause or review hid execution, it defaults to `queued` rather than assuming completion.

A `blocked` report pauses work even after review. `needs-decision` pauses work only until review finishes; afterwards that claim falls through to the usual status rules. Without an applicable claim, a review run or a task already in review stays `in-review`; other worker runs return to `running`.

A `done` claim leads to `in-review` until a single review or both review axes finish, then `done`. The legacy `requireReview` argument has no effect. A finishing review counts immediately for run completion. On refresh, `task_status` uses recorded review and requires a clean worktree to accept `done`. A missing worktree yields `queued`. Otherwise PR-labelled tasks already `done` or `in-review` retain that status before claims are considered. Without an applicable claim, refresh preserves `in-review`, then prefers `running` for dirty, ahead or running tasks, otherwise keeps `done` or returns `queued`.

Only `done` can close normally, with a finished review and passing verification. Force allows other statuses and skips verification, but cannot record `completed`. A `cancelled`, `abandoned`, or `superseded` close (with force when the task is not done) skips the finished-review and verify gates. Closing archives the task as `completed` (default), `cancelled`, `abandoned` (force default) or `superseded`. These outcomes are invalid as active statuses.

### Individual review findings

In a review, submit one `task_submit` issue per finding, for example `mandatory | correctness | src/main.ts:42 | Missing empty input check`. Use `advisory` for optional work. Plain issues default to mandatory. IDs combine the review run and issue number. Mandatory issues request changes on an axis; advisory-only issues do not. Resolving one mandatory finding does not approve that axis. Repeat the review after repairs.

Aggregate triage, a later pass and force cannot clear mandatory findings. Resolve each before completion, close or pull request delivery. Exceptions and their reasons remain in task history. Legacy reports without submitted issues retain aggregate triage.
