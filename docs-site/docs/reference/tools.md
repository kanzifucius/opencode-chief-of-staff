---
title: "Tools"
description: "Every plugin tool, what it does, and when it is registered."
keywords: ["tools", "task_open", "brief_ensure", "task_close"]
---

## Chief-only tools

Delegated agents (`scout`, `worker`, `reviewer`, `pr-creator`) are refused on gate tools such as `task_findings`, `task_close`, `task_open`, `task_stakes`, `brief_grill`, `brief_close`, `task_worktree`, `task_worktree_remove` and `state_migrate`, and on `task_pr` with `force`. Only the chief decides. Delegates keep the few tools they need: `task_submit`, `task_verify` (reviewer, pr-creator), `task_pr` (pr-creator), `repo_map` (scout), `task_status` and `repo_index`. A refused call tells the agent to report with `task_submit`.

**Safety limits.** Git and other subprocesses time out after 120 seconds and run with `GIT_TERMINAL_PROMPT=0`, so a missing credential fails instead of hanging. A lock left by a stopped process is reclaimed after 5 minutes. `task_pr` refuses to push the configured `git.statusBase` as well as `main` and `master`. If the worktree lockdown cannot be applied, it fails closed rather than leaving the child unrestricted. Task front matter values are flattened or escaped, so a newline in a title cannot inject a key.

## Check completion readiness

Run `/chief-check <task-id>` to see criteria, reported checks, review verdicts, findings and the next action. It applies the same completion and worktree checks as `/chief-close` without changing files. Close checks again when you run it.

An active task takes precedence over an older task with the same ID. Otherwise the command shows the latest archived outcome and retained evidence. Older archives may lack criteria or checks.

Tools register on the home-repo plugin instance and on each worktree instance that can find the home store. A child moved into a worktree is served by that instance, so `pr-creator` can call `task_pr` from there. Routing stays on the home instance. `task_seams`, `task_prototype`, and `task_bug_loop` stay registered when their flags are off. The matching gates fire only when the flag is on.

Every plugin tool, including `task_verify` and `task_pr`, is a direct tool. Agents call them by name. They are not Code Mode catalog tools. At startup the plugin warns once if a mapped `pr-creator` or `[pr]` target cannot reach `task_pr` or `task_verify` that way.

When `features.narrate` is on, each tool updates the row title while it runs.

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

`low` applies to all runs, including unrated tasks. High **stakes** add `high` checks regardless of model or complexity. Implementation covers `impl` and `escalate`; a bug uses `bug` instead. Research covers `lookup`, `gather` and `research`. Use mapped labels `docs` or `documentation`, and `design` for specialist work. Each review axis must supply its own checks.

Give the worker the exact names in the brief. Missing or failed reported checks prevent done, normal PR creation and completed closure. Repeat the indicated delegation with passing `task_submit` checks. The latest tracked run per category replaces earlier evidence; new work clears review evidence. Legacy records without tracked completion runs retain their existing gates. Review verdicts and `task_verify` remain separate requirements.

A routed child can call `task_submit` once before idle with its `task`, `status` (`done`, `blocked` or `needs-decision`), `summary`, `evidence`, `changedFiles` and `issues`. The last three are arrays of non-blank single-line strings; use `[]` when there are none. Keep the summary to one line.

The caller's session selects the run. Submission replaces its Markdown report (including a dedicated review-axis report where configured). Retrying the same result is harmless; conflicting results and first submissions after completion are refused. At idle the saved result takes precedence over Markdown and the usual review and verification gates apply. Without a submission, idle still reads the task report.

## Task explanation

`/chief-explain <task-id>` explains one active or archived task. It shows `blockedBy` edges, the review and verify rules that already gate close and routing, and the session profile, route profile, and next profile after a failed verify. It recommends one next action from those facts. An active file takes precedence over an archive. The command does not write state. See [Commands](commands.md).

## Task history

After safety checks and before cleanup, `task_close` saves a record under `<stateDir>/history/` even when wiki lines are off. `terminal` defaults to `completed`, or `abandoned` with `force`. You can specify `cancelled`, `abandoned` or `superseded`; unfinished work still requires `force`, which cannot record completion. `outcome` remains free text.

Use `listTaskHistory(store, optionalTaskId)` from `src/store/history.ts` for newest-first records, including reused IDs. Records include the task file revision (SHA-256), closure time and available session, review, spend and worktree commit details. History stays off the active board. If cleanup fails, the active task can still appear; retrying the same unchanged file preserves the first record.

`/chief-history <task-id>` prints those archives together with the active task file and the workflow events for that id. Attempts are chronological: each archive, then the active file only when it is a new generation. Events inside an attempt stay in time order, and each delegated run is labelled the first time it appears. The default reply keeps the latest 20 events and the latest 20 attempts. `limit`, `kind`, `attempt`, and `since` shorten a long history. See [Commands](commands.md). The command does not write state.

## Project reconciliation

`reconcileProject(store)` in `src/store/reconcile.ts` compares runs, tasks, worktrees, reports, closure journals, `blockedBy` edges, and session checklists. It returns `{ consistent, findings }`. `consistent` is true when nothing disagreed. Each finding has a `category`, a `remedy`, and a `summary`. Optional `task`, `runId`, and `session` name the record.

The remedies are `resume-closure`, `rebuild-checklist`, `reassociate-worktree`, `resolve-orphan`, and `reconcile-dependency`. They name the recovery. The function does not run it. `/chief-recover` does.

These are not inconsistencies: a task that is queued, running, blocked, needs-decision, in-review, or done; an unfinished run, including one whose report is not written yet; a pending blocker; a blocker that is done or archived as completed; an open checklist line that matches the task; a closed checklist line whose task file has gone; and a worktree record that matches the task and is on disk. A missing or mismatched worktree, a claimed report that is gone, an interrupted closure, a dependency cycle, a missing or unsuccessful dependency, and a checklist that has drifted are findings. A held `locks/<id>` hides that task, so a live close is not classified as interrupted.

## Chief doctor

`/chief-doctor` calls `reconcileProject` and prints the findings grouped by urgency. It takes no arguments. A consistent project replies `Project is consistent. No recovery actions.` Otherwise the reply counts the recovery actions, says nothing was changed, and lists **Now**, **Soon**, and **Later**. Empty groups are omitted. Now is `resume-closure`. Soon is `reassociate-worktree`, then `reconcile-dependency`, then `rebuild-checklist`. Later is `resolve-orphan`. Each line is the finding summary. Extra arguments are refused before the comparison. The command does not write, delete, or repair. See [Commands](commands.md).

## Chief resume

`/chief-resume` reconstructs work across session briefs and recommends what to continue. With no argument it reads every open brief, then tasks and archives that have no session brief. Pass a file key, slug, or attached OpenCode chat to read that brief, including one that is closed. `recommendContinuation(store, focus?)` in `src/store/resume.ts` is the function later recovery should call. It uses `listSessionBriefs`, `listTaskHistory`, `workflowEvents`, and `reconcileProject`. It does not attach a chat and it does not apply a remedy.

The reply starts with the recommendation, then one section per brief. Each section gives the goal, the settled decisions, completed attempts, interrupted attempts, and ready work. A completed archive, or a live file that is still that generation and is done, is completed and is not started again. A cancelled, abandoned, or superseded archive is closed and is not started again. On the live generation, a run that has a `started` event and no later `submitted` or `finished` event is interrupted, as is a task that is running or in review with no finished run. A started run on an archived attempt stays with that archive. An interrupted close is the `resume-closure` finding for that task: the recommendation says to resume the close and does not start the task again. Ready work is a live task whose blockers are completed and which is not already interrupted. The recommendation starts a queued task, continues a blocked task or a running task whose latest run was submitted, continues a review, and waits on a needs-decision task. A task that is still waiting on a blocker is left out of the ready list.

The command says nothing was changed. When `reconcileProject` has findings, it adds a count and leaves them with `/chief-doctor`. Extra arguments are refused before the read. `/chief resume` is not an alias. See [Commands](commands.md).

## Chief recover

`/chief-recover` applies the remedies `reconcileProject` names. `recoverProject(store, request, resumeClose)` in `src/store/recover.ts` is the function. It calls `reconcileProject` again after the pass and reports how many findings remain. It does not choose the next task to start. That stays with `recommendContinuation`.

With no argument, the pass runs worktree reassociation, closure resume, dependency reconciliation, checklist rebuild, and orphan resolution, in that order. Pass `worktree`, `closure`, `dependency`, `checklist`, or `orphan` to run one, plus an optional task id. The reply has one group per action. Each line says what was applied, what was left in place, or what was already settled.

Checklist rebuild calls `syncSessionChecklist`. Goal, scope, decisions, and other text outside the checklist markers stay. A closed ledger line whose task file is gone stays. Closure resume calls `task_close` with the journal's own outcome. When `task_close` refuses, the journal and the task file stay, and the summary includes the refusal. Worktree recovery points the task and the record at the directory that is on disk, moves a misnamed record onto the task id, and records an existing directory as adopted (`created: false`). A misnamed record stays where it is while an interrupted close still owns that task, and it stays where it is when the task file is already gone, so the close still sees the binding it recorded. It does not delete a directory. A shared path, or two directories that both exist, is left for a decision. Orphan recovery removes a run, a session index, a worktree record, or an early closure journal when the thing it points at is already gone. A report file, an unreadable file, and a worktree directory that is still present are kept. Dependency recovery drops a `blockedBy` edge only when the blocker is already completed on another brief. A cycle, a missing blocker, and a cancelled, abandoned, or superseded blocker stay.

A second pass writes nothing the first pass already settled. Repeating a skip leaves the same bytes in place. Flags are refused before the comparison. `/chief-doctor` and `/chief-resume` stay read-only. `/chief recover` is not an alias. See [Commands](commands.md).

## Always registered

When several workers update tasks on the same brief, checklist regeneration runs one writer at a time. Each writer rereads the brief and task records. Keep manual notes outside the generated checklist markers.

| Tool | What it does |
| --- | --- |
| `task_open` | Opens a task and allocates a stable readable id from `title`. Optional `workItem` prefix and explicit `task`. Requires runnable `doneWhen` and non-empty `ac`. A leading `Done when:` on `doneWhen` is stripped before the value is stored, so the checklist keeps one prefix. Optional `blockedBy`, `seams`, and `kind: bug`. With a chief session and a session brief, sets `brief_session` and regenerates the checklist. Unknown blocker ids, a blocker on another brief, and a cycle are refused. Without a session id, keeps the legacy open path. When `features.grill` is on, a chief-session open refuses until the brief is confirmed or skipped. When `features.spec` is on, a second task refuses until the spec exists with a Testing decisions seam and the ticket draft is approved. |
| `task_seams` | Records test seams on an open task. Pass a short string, or a list of `{ name, catches, misses }`. Regenerates the checklist when the task is bound. |
| `task_prototype` | Records a prototype verdict and the question it settled. Optional `prototypeTask` marks the throwaway branch. `implements: true` on that prototype task records that the verdict is the implementation, which `task_pr` requires before it will open a pull request for that branch. |
| `task_bug_loop` | Records that one Done when command already failed. The command must be one of that task's Done when commands. Writes `bug_loop`. Does not mark the task done. |
| `task_stakes` | Records `low` or `high`. Stakes do not choose the model. After a low complexity and low stakes rating, the tool tells the chief to send `[impl]`. |
| `task_findings` | Supply only `task` to list individual findings. Resolve one with `findingId` and `resolution` (`fixed` or `exception`, which requires a non-blank `reason`). Separately records `confirmed` (with citations), `not-reproduced`, or `none`. Required after a review before `[escalate]` or a repair implement. With `features.reviewAxes` on, both axes must finish first. A confirmed finding then needs `file:line` plus the standard name, or the AC sentence. Optional `axis` is `standards` or `spec`. |
| `task_verify` | Runs this task's Done when commands in the worktree and records `pass` or `fail`. A command that exits 0 and reports that it ran no checks, for example `nothing to run`, is refused and is not recorded as `pass`. Timeout is `verify.timeoutMs`. A fail on a `kind: bug` task also stores the failing command as `bug_loop`. Verify does not mark the task done. In profile routing a later implement or escalate can move to the next profile after a fail. |
| `task_pr` | Opens a pull request ready for review. Set `pr.draft` to `true` to create a draft, or pass `ready` to stay ready for review when that flag is on. Refuses a throwaway prototype unless the chief recorded that the verdict is the implementation, even with `force`. Also refuses dirty trees, default-branch push, force-push, pending findings, unfinished required review, a missing required verify pass, and a status that is not ready, unless `force`. Ask the user before you pass `force`. If the task is `needs-decision`, replace the status line in the task report with `status: done`, call `task_status`, then call `task_pr` again. It checks those gates, not a later `[pr]` report. A `[pr]` child may call it while that step is open. Pushes via `pr.push`. It then asks `gh`, `az`, and `glab` which one can see this remote. The host only chooses the order: GitHub tries `gh` first, Azure DevOps tries `az` first, and GitLab tries `glab` first. The first tool that can see the remote creates the pull request. If none can, it writes the body under `<stateDir>/reports/<id>-pr.md` and returns a create link when the host is known. Bitbucket has no official create command. `dryRun` writes the body and skips the push and the create. The detect step only asks whether a tool can see the remote. When `pr.push` is `"ask"`, the tool uses the caller session, an optional `session` argument, the task's bound session, or the session brief. After it opens or attaches a PR, the task stays open until the branch is merged. Call `task_close` only after that merge. |
| `repo_map` | Writes a compact sub-repo map to `paths.wiki/maps/<repo>.md`. Refuses over `context.mapMaxLines`. Used after scout `[map] <repo>`. |
| `state_migrate` | Moves a flat state folder into one folder per session brief. Call it once when the store still has `sessions/<key>.md` files or a top-level `tasks/`, `reports/`, `worktrees/` or `briefs/` folder. Close running children and copy the folder first. A store already on the folder layout is left alone, and the index is checked. |
| `task_close` | Closes a finished task. After `task_pr` opens a PR, the task stays open until the branch is merged. Removes the worktree when safe, checks the session checklist off, then deletes the legacy brief, the task reports (`reports/<id>.md`, `reports/<id>-standards.md`, `reports/<id>-spec.md`, and `reports/<id>-pr.md`), the task record, and the worktree state. Writes a wiki line when `close.wikiLine` is on. Refuses if not done (unless `force`), if a required review is unfinished, if findings are pending, if required verify has not passed, or if the worktree is dirty or unmerged. A squash merge counts as merged when the clean worktree's tree is already on the base. When the task records a pull request from `task_pr`, close looks up that request with `gh`, `az`, or `glab`. A merged request counts as landed even if the local tree has moved or the local branch is missing. An open request, a request closed without merging, or a lookup that fails still refuses, and the reply says why. A refused close leaves those files in place. A reopen needs a new task id. |

## Briefs (`features.briefs`)

| Tool | What it does |
| --- | --- |
| `brief_ensure` | Creates or loads a session brief for the current chief session. Idempotent for that chat. Optional `title` and durable `slug`. The same slug from a later chat attaches instead of starting fresh. |
| `brief_resume` | Attaches the current chief session to an existing open brief. Pass `slug` to pick one. Omit to attach to the latest open brief. Creates nothing. |
| `brief_close` | Marks the session brief closed, keeps the file, and moves `sessions/<key>/` to `archive/<key>/`. Removes `brief.md.bak` when checklist sync wrote that backup of a legacy unmarked `## Tasks` section. The backup stays while the brief is open, so the unmarked text can be restored. Refuses while checklist tasks are still open unless `force`. When `close.retro` is on, also refuses until `brief_retro` has written a `Retro:` line. `force` archives and reports that the retro was skipped. A refused close leaves the backup in place. Copies settled `brief_decide` lines into `paths.wiki/decisions.md` and any `## Terms` into `paths.wiki/terms.md`. Each line is dated. A claim about code cites `repo@commit` for the merged task commit, or the branch head if that branch is still present. Does not copy the session transcript. A second close does not duplicate a line already written. With no decisions and no terms, the wiki write is skipped. `task_close` still writes its own `closed-tasks.md` line when `close.wikiLine` is on. |
| `brief_retro` | Records `Retro: <one proposal>` or `Retro: none. <reason>` outside the generated task markers. Does not edit `AGENTS.md`, add a lint rule, or open a task. Registered whenever briefs are on, including when `close.retro` is off. |
| `brief_migrate` | Ensures the session brief, links open tasks that still use `briefs/<id>.md`, copies Goal and Scope onto the session brief and Done when onto the task, then regenerates the checklist. Leaves legacy files unless `cleanup` is true. |
| `brief_decide` | Appends `D<n>: <question>. <answer>. <date>.` under `## Decisions`, outside the generated task markers. |
| `brief_grill` | Writes `grill: confirmed` or `grill: skipped` plus a one-line reason. Confirmed is refused when `## Decisions` is empty unless the reason says there was nothing to decide. Skipped requires a reason. |

## Spec and tickets (`features.briefs` and `features.spec`)

| Tool | What it does |
| --- | --- |
| `spec_write` | Writes `<stateDir>/sessions/<key>/spec.md` with Problem, Solution, Implementation decisions, Testing decisions, and Out of scope. Quotes decisions and seams already on the brief. Does not read the repo and does not run git. Writes `Spec: <path>` on the brief. Refuses when `features.grill` is also on and the grill is not confirmed or skipped. |
| `ticket_draft` | Stores a proposed ticket list on the session brief. Does not open tasks. A new draft is unapproved until `ticket_approve`. Same grill refusal as `spec_write`. |
| `ticket_approve` | Marks the last ticket draft approved. Does not open tasks. Refuses when there is no draft. |

## Size, complexity, worktrees, status, areas

| Tool | Flag | What it does |
| --- | --- | --- |
| `task_size` | `features.sizing` | Records files, repositories, bytes, and approximate tokens. More than `sizing.lightMaxTokens` is heavy. `sizing.deepMinRepos` or more repositories sends gathering to `[gather/deep]`. |
| `task_complexity` | `features.complexity` | Records the rating. High: cause unknown, design choice open, or `complexity.highMinDirs` directories. Low: none of those and at most `complexity.lowMaxFiles` files. Otherwise normal. Calling it again with `design_choice: false` clears the prototype gate. |
| `task_worktree` | `features.worktrees` | Creates the worktree, or adopts an existing one, and records it. One task per worktree. Always fetches `origin` and branches from `origin/<git.statusBase>` (default `origin/main`). An optional `base` may only name that status branch. With areas and `cloneMissing`, clones a missing repo from the area-file URL only. Per-repo `settings.branchTemplate` overrides the plugin template. With `git.worktrees` `"worktrunk"`, ensures every known clone has a Worktrunk `copy-ignored` post-start hook and runs `wt step copy-ignored` after a create (agent switches keep `--no-hooks`). With `installDeps` on, installs dependencies and records pass or fail. |
| `task_worktree_remove` | `features.worktrees` | Removes a worktree it created, via the same backend. Refuses uncommitted changes. Deletes the branch only if it is merged. |
| `task_status` | `features.status` | Refreshes each task from git and from its report. Writes the task files and prints id, title, status, agent, `brief_session`, the brief path `sessions/<key>/brief.md`, and `pr_url` when set. A `[pr]` report does not change implementation `status`. Its claimed status is stored as `pr_status`. A full refresh prints `Ready:` with open tasks whose blockers are done or archived as completed. Groups by area when area files exist. |
| `repo_index` | `features.areas` | Lists areas, lists an area's repos, or resolves one repo by name. Does not clone. Includes a reformat instruction when an area file is still in the old loose format. |

### Dependency outcomes

`task_status` and board cards show each `blockedBy` outcome. On the same brief, an active task takes precedence over earlier uses of its ID: `done` counts as completed and every other status is pending. Otherwise the latest history record applies. Only `completed` satisfies an edge. A forced close defaults to `abandoned`; `cancelled` and `superseded` also keep dependants waiting. Use a fresh ID for unrelated work.

`task_open` accepts pending and completed dependencies. A missing record is not proof of success: legacy closes deleted the task without keeping history. Check the old brief, reports or merge evidence before restoring a record or correcting `blocked_by` in the dependent task file. Replace unsuccessful dependencies with the intended task ID.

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
