---
title: "Tools"
description: "Every plugin tool, what it does, and when it is registered."
keywords: ["tools", "task_open", "brief_ensure", "task_close"]
---

Tools register on the home-repo plugin instance and on each worktree instance that can find the home store. A child moved into a worktree is served by that instance, so `pr-creator` can call `task_pr` from there. Routing stays on the home instance. `task_seams`, `task_prototype`, and `task_bug_loop` stay registered when their flags are off. The matching gates fire only when the flag is on.

Every plugin tool, including `task_verify` and `task_pr`, is a direct tool. Agents call them by name. They are not Code Mode catalog tools. At startup the plugin warns once if a mapped `pr-creator` or `[pr]` target cannot reach `task_pr` or `task_verify` that way.

When `features.narrate` is on, each tool updates the row title while it runs.

## Task history

After safety checks and before cleanup, `task_close` saves a record under `<stateDir>/history/` even when wiki lines are off. `terminal` defaults to `completed`, or `abandoned` with `force`. You can specify `cancelled`, `abandoned` or `superseded`; unfinished work still requires `force`, which cannot record completion. `outcome` remains free text.

Use `listTaskHistory(store, optionalTaskId)` from `src/store/history.ts` for newest-first records, including reused IDs. Records include the task file revision (SHA-256), closure time and available session, review, spend and worktree commit details. History stays off the active board. If cleanup fails, the active task can still appear; retrying the same unchanged file preserves the first record.

## Always registered

When several workers update tasks on the same brief, checklist regeneration runs one writer at a time. Each writer rereads the brief and task records. Keep manual notes outside the generated checklist markers.

| Tool | What it does |
| --- | --- |
| `task_open` | Opens a task and allocates a stable readable id from `title`. Optional `workItem` prefix and explicit `task`. Requires runnable `doneWhen` and non-empty `ac`. A leading `Done when:` on `doneWhen` is stripped before the value is stored, so the checklist keeps one prefix. Optional `blockedBy`, `seams`, and `kind: bug`. With a chief session and a session brief, sets `brief_session` and regenerates the checklist. Unknown blocker ids, a blocker on another brief, and a cycle are refused. Without a session id, keeps the legacy open path. When `features.grill` is on, a chief-session open refuses until the brief is confirmed or skipped. When `features.spec` is on, a second task refuses until the spec exists with a Testing decisions seam and the ticket draft is approved. |
| `task_seams` | Records test seams on an open task. Pass a short string, or a list of `{ name, catches, misses }`. Regenerates the checklist when the task is bound. |
| `task_prototype` | Records a prototype verdict and the question it settled. Optional `prototypeTask` marks the throwaway branch. `implements: true` on that prototype task records that the verdict is the implementation, which `task_pr` requires before it will open a pull request for that branch. |
| `task_bug_loop` | Records that one Done when command already failed. The command must be one of that task's Done when commands. Writes `bug_loop`. Does not mark the task done. |
| `task_stakes` | Records `low` or `high`. Stakes do not choose the model. After a low complexity and low stakes rating, the tool tells the chief to send `[impl]`. |
| `task_findings` | Records `confirmed` (with citations), `not-reproduced`, or `none`. Required after a review before `[escalate]` or a repair implement. With `features.reviewAxes` on, both axes must finish first. A confirmed finding then needs `file:line` plus the standard name, or the AC sentence. Optional `axis` is `standards` or `spec`. |
| `task_verify` | Runs this task's Done when commands in the worktree and records `pass` or `fail`. A command that exits 0 and reports that it ran no checks, for example `nothing to run`, is refused and is not recorded as `pass`. Timeout is `verify.timeoutMs`. A fail on a `kind: bug` task also stores the failing command as `bug_loop`. Verify does not mark the task done. In profile routing a later implement or escalate can move to the next profile after a fail. |
| `task_pr` | Opens a pull request ready for review. Set `pr.draft` to `true` to create a draft, or pass `ready` to stay ready for review when that flag is on. Refuses a throwaway prototype unless the chief recorded that the verdict is the implementation, even with `force`. Also refuses dirty trees, default-branch push, force-push, pending findings, unfinished required review, a missing required verify pass, and a status that is not ready, unless `force`. Ask the user before you pass `force`. If the task is `needs-decision`, replace the status line in the task report with `status: done`, call `task_status`, then call `task_pr` again. It checks those gates, not a later `[pr]` report. A `[pr]` child may call it while that step is open. Pushes via `pr.push`. It then asks `gh`, `az`, and `glab` which one can see this remote. The host only chooses the order: GitHub tries `gh` first, Azure DevOps tries `az` first, and GitLab tries `glab` first. The first tool that can see the remote creates the pull request. If none can, it writes the body under `<stateDir>/reports/<id>-pr.md` and returns a create link when the host is known. Bitbucket has no official create command. `dryRun` writes the body and skips the push and the create. The detect step only asks whether a tool can see the remote. When `pr.push` is `"ask"`, the tool uses the caller session, an optional `session` argument, the task's bound session, or the session brief. After it opens or attaches a PR, the task stays open until the branch is merged. Call `task_close` only after that merge. |
| `repo_map` | Writes a compact sub-repo map to `paths.wiki/maps/<repo>.md`. Refuses over `context.mapMaxLines`. Used after scout `[map] <repo>`. |
| `task_close` | Closes a finished task. After `task_pr` opens a PR, the task stays open until the branch is merged. Removes the worktree when safe, checks the session checklist off, then deletes the legacy brief, the task reports (`reports/<id>.md`, `reports/<id>-standards.md`, `reports/<id>-spec.md`, and `reports/<id>-pr.md`), the task record, and the worktree state. Writes a wiki line when `close.wikiLine` is on. Refuses if not done (unless `force`), if a required review is unfinished, if findings are pending, if required verify has not passed, or if the worktree is dirty or unmerged. A squash merge counts as merged when the clean worktree's tree is already on the base. When the task records a pull request from `task_pr`, close looks up that request with `gh`, `az`, or `glab`. A merged request counts as landed even if the local tree has moved or the local branch is missing. An open request, a request closed without merging, or a lookup that fails still refuses, and the reply says why. A refused close leaves those files in place. A reopen needs a new task id. |

## Briefs (`features.briefs`)

| Tool | What it does |
| --- | --- |
| `brief_ensure` | Creates or loads a session brief for the current chief session. Idempotent for that chat. Optional `title` and durable `slug`. The same slug from a later chat attaches instead of starting fresh. |
| `brief_resume` | Attaches the current chief session to an existing open brief. Pass `slug` to pick one. Omit to attach to the latest open brief. Creates nothing. |
| `brief_close` | Archives the session brief in place. File kept. Removes `sessions/<key>.md.bak` when checklist sync wrote that backup of a legacy unmarked `## Tasks` section. The backup stays while the brief is open, so the unmarked text can be restored. Refuses while checklist tasks are still open unless `force`. When `close.retro` is on, also refuses until `brief_retro` has written a `Retro:` line. `force` archives and reports that the retro was skipped. A refused close leaves the backup in place. Copies settled `brief_decide` lines into `paths.wiki/decisions.md` and any `## Terms` into `paths.wiki/terms.md`. Each line is dated. A claim about code cites `repo@commit` for the merged task commit, or the branch head if that branch is still present. Does not copy the session transcript. A second close does not duplicate a line already written. With no decisions and no terms, the wiki write is skipped. `task_close` still writes its own `closed-tasks.md` line when `close.wikiLine` is on. |
| `brief_retro` | Records `Retro: <one proposal>` or `Retro: none. <reason>` outside the generated task markers. Does not edit `AGENTS.md`, add a lint rule, or open a task. Registered whenever briefs are on, including when `close.retro` is off. |
| `brief_migrate` | Ensures the session brief, links open tasks that still use `briefs/<id>.md`, copies Goal and Scope onto the session brief and Done when onto the task, then regenerates the checklist. Leaves legacy files unless `cleanup` is true. |
| `brief_decide` | Appends `D<n>: <question>. <answer>. <date>.` under `## Decisions`, outside the generated task markers. |
| `brief_grill` | Writes `grill: confirmed` or `grill: skipped` plus a one-line reason. Confirmed is refused when `## Decisions` is empty unless the reason says there was nothing to decide. Skipped requires a reason. |

## Spec and tickets (`features.briefs` and `features.spec`)

| Tool | What it does |
| --- | --- |
| `spec_write` | Writes `<stateDir>/sessions/<key>.spec.md` with Problem, Solution, Implementation decisions, Testing decisions, and Out of scope. Quotes decisions and seams already on the brief. Does not read the repo and does not run git. Writes `Spec: <path>` on the brief. Refuses when `features.grill` is also on and the grill is not confirmed or skipped. |
| `ticket_draft` | Stores a proposed ticket list on the session brief. Does not open tasks. A new draft is unapproved until `ticket_approve`. Same grill refusal as `spec_write`. |
| `ticket_approve` | Marks the last ticket draft approved. Does not open tasks. Refuses when there is no draft. |

## Size, complexity, worktrees, status, areas

| Tool | Flag | What it does |
| --- | --- | --- |
| `task_size` | `features.sizing` | Records files, repositories, bytes, and approximate tokens. More than `sizing.lightMaxTokens` is heavy. `sizing.deepMinRepos` or more repositories sends gathering to `[gather/deep]`. |
| `task_complexity` | `features.complexity` | Records the rating. High: cause unknown, design choice open, or `complexity.highMinDirs` directories. Low: none of those and at most `complexity.lowMaxFiles` files. Otherwise normal. Calling it again with `design_choice: false` clears the prototype gate. |
| `task_worktree` | `features.worktrees` | Creates the worktree, or adopts an existing one, and records it. One task per worktree. Fetches `origin` and branches from its default branch. With areas and `cloneMissing`, clones a missing repo from the area-file URL only. Per-repo `settings.branchTemplate` overrides the plugin template. With `installDeps` on, installs dependencies and records pass or fail. |
| `task_worktree_remove` | `features.worktrees` | Removes a worktree it created, via the same backend. Refuses uncommitted changes. Deletes the branch only if it is merged. |
| `task_status` | `features.status` | Refreshes each task from git and from its report. Writes the task files and prints id, title, status, agent, `brief_session`, the brief path `sessions/<key>.md`, and `pr_url` when set. A `[pr]` report does not change implementation `status`. Its claimed status is stored as `pr_status`. A full refresh prints `Ready:` with open tasks whose blockers are done or archived as completed. Groups by area when area files exist. |
| `repo_index` | `features.areas` | Lists areas, lists an area's repos, or resolves one repo by name. Does not clone. Includes a reformat instruction when an area file is still in the old loose format. |

### Dependency outcomes

`task_status` and board cards show each `blockedBy` outcome. On the same brief, an active task takes precedence over earlier uses of its ID: `done` counts as completed and every other status is pending. Otherwise the latest history record applies. Only `completed` satisfies an edge. A forced close defaults to `abandoned`; `cancelled` and `superseded` also keep dependants waiting. Use a fresh ID for unrelated work.

`task_open` accepts pending and completed dependencies. A missing record is not proof of success: legacy closes deleted the task without keeping history. Check the old brief, reports or merge evidence before restoring a record or correcting `blocked_by` in the dependent task file. Replace unsuccessful dependencies with the intended task ID.
