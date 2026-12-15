---
title: "How a task flows"
description: "The steps the chief takes from session brief to close."
keywords: ["task flow", "brief", "worktree", "review", "close"]
---

The chief does these in order. Code checks each one. The workflow flags below are on by default. An explicit `false` turns that step off. See [Configuration](../reference/configuration.md) for the full default path and the key that turns each flag off.

``` mermaid
flowchart TD
  A[brief_ensure] --> B[Grill]
  B --> C[task_open]
  C --> D[task_size]
  D --> E{Heavy?}
  E -->|yes| F[scout gather]
  E -->|no| G[Worktree]
  F --> G
  G --> H["[impl] worker"]
  H --> I[Review]
  I --> J[task_findings]
  J --> K[task_verify]
  K --> L[task_pr]
  L --> M[task_close]
  M --> N[brief_close]
```

1. **Session brief.** `brief_ensure` creates or loads `<stateDir>/sessions/<key>/brief.md`. Pass a durable `slug` so a later chat can `brief_resume`. Fill Goal and Scope. Record settled decisions with `brief_decide`. A later chat can run `/chief-resume` to reconstruct the goal, decisions, completed and interrupted attempts, and ready work across the chats attached to the brief. The reply recommends what to continue and names completed work so it is not repeated. It does not attach the chat or change files. `brief_resume` still attaches the chat. By default a chief-session `task_open` refuses until `brief_grill` marks the brief `confirmed` or `skipped`. Skip with a one-line reason for a single known fix. `brief_ensure` does not start the grill. Set `features.grill` to `false` to open without that mark.

2. **Name.** `task_open` with a short title, runnable `doneWhen`, and `ac`. A leading `Done when:` on `doneWhen` is stripped before the value is stored. The checklist then renders one `Done when:` prefix. It allocates a readable id such as `billing-fix-invoice`. The same id keys the worktree and close. By default a second task on that brief refuses until `spec_write` has written the spec and Testing decisions lists at least one seam, and until `ticket_approve` has accepted a draft. A single known fix does not need either. Set `features.spec` to `false` to open a later task without that draft. Optional `kind: bug` marks a defect. Optional `blockedBy` lists task ids that must finish first.

3. **Size.** `task_size` with the task id and candidate files. The result says light or heavy. More than `sizing.lightMaxTokens` (default 30,000) is heavy. Tokens are bytes divided by four.

4. **Map**, optional. For an unfamiliar sub-repo, scout `[map] <repo>` surveys layout and calls `repo_map`. Gather does not require a map.

5. **Gather**, if heavy. A scout replies with paths read, what it found, and what it ruled out. It does not write a file and does not choose the next step.

6. **Complexity and stakes**, if you still use them as notes. `task_complexity` maps three facts to `low`, `normal`, or `high`. `task_stakes` records `low` or `high`. Neither chooses the model. After a low complexity and low stakes rating, both tools tell the chief to send `[impl]`. By default, when `design_choice` is true, `[impl]` refuses until the choice is settled or `task_prototype` records a verdict. Set `features.prototype` to `false` to implement while that choice is open.

7. **Worktree.** `task_worktree` with the task id and the sub-repo. It always fetches `origin` and branches from `origin/<git.statusBase>` (default `origin/main`). An optional `base` may only name that same status branch; any other base is refused. With `git.worktrees` set to `"worktrunk"`, it also ensures each clone has a Worktrunk `copy-ignored` post-start hook and copies gitignored files (such as `.env`) into a newly created worktree. With `features.installDeps` on, it then installs dependencies and records pass or fail.

8. **Brief slice.** Goal and Scope stay on the session brief. Done when and AC live on the task. Do not write new `<stateDir>/briefs/<id>.md` files. Call `brief_migrate` once if open legacy briefs remain.

9. **Implement.** Send `[impl] <id>`. The older `[impl/low]`, `[impl/normal]`, and `[impl/high]` labels stay valid and are rewritten to `[impl]`. By default a `kind: bug` task must already have a failing Done when command: call `task_verify`, or run one Done when command and call `task_bug_loop`. Set `features.bugLoop` to `false` to implement a bug before that fail. By default implement and review also wait until each `blockedBy` task is done or archived as completed. Set `features.frontier` to `false` to send those steps anyway. Implement does not wait for seams. Set `features.seams` to `false` to skip the high-close `Red:` line. The worker session is moved into the worktree. The chief favours the worker for product work, even though it has broad rights on the home repo.

10. **Review.** By default `[review]` is refused. Send `[review/standards] <id>` and `[review/spec] <id>`. Each starts a fresh reviewer session in the same worktree. That session may write its axis report and no other file. Set `features.reviewAxes` to `false` to send one `[review] <id>` instead. `task_status` shows each axis as `pending`, `running`, `passed`, `changes-requested`, `inconclusive` or `failed`. A reviewer can use `task_submit`: `done` with no issues passes, mandatory issues request changes, advisory-only issues still pass, `blocked` fails and `needs-decision` without issues is inconclusive. Alternatively, start the axis report or final reply with `Verdict: passed`, `Verdict: changes-requested`, `Verdict: inconclusive` or `Verdict: failed`. Missing, unchanged or unclear reports do not pass. A passing spec report that marks each `@criteria` item `passed` or `failed` on that item's line is copied onto the review run when `task_submit` omits the checks. Once both axes pass or request changes, findings become `pending`. Investigate requested changes with `task_findings`, repair confirmed issues and rerun each stale axis. Both axes must pass for normal delivery. Each new worktree review records HEAD, staged and unstaged changes and non-ignored untracked files when the reviewer starts. Workflow files in the configured state directory are excluded. If the implementation changes during or after review, or Git cannot check it, `task_status` marks the affected review `stale`. Repeat each stale review before confirming findings, repairing, opening a pull request or closing. Unchanged approvals still count. Older records without a revision retain their previous meaning.

11. **Confirm findings.** Before `[escalate]` or a repair `[impl]`, send scout `[lookup]` to re-read cited paths, then `task_findings` with `confirmed` (file:line citations), `not-reproduced`, or `none`.

12. **Verify.** `task_verify` runs that task's Done when commands in the worktree and records `pass` or `fail`. A command that exits 0 and reports that it ran no checks is not a pass. The tool refuses and leaves the previous verify result unchanged. It does not mark the task done. Close and `task_pr` need a pass on every task.

13. **Pull request.** When the work is done and the gates are clear, call `task_pr` or send `[pr] <id>` to `pr-creator`. Both tools are direct on the home instance and on the worktree instance, so `pr-creator` calls `task_pr` by name from the worktree. A `[pr]` reply that says blocked or needs-decision leaves implementation `status` as `done` and records `pr_status`. `task_pr` still checks review, findings, and verify. A finished review does not restore `needs-decision` from the implement report. If `task_pr` still refuses that status, replace the report status line with `status: done`, call `task_status`, then call `task_pr` again. Ask the user before you pass `force`. It does not refuse because that later report was blocked. It pushes the task branch only, never force, never `main` or `master`. It then uses the pull request tool that can see the remote: `gh`, `az`, or `glab`. The request is ready for review unless you set `pr.draft` to `true`. Pass `ready` to stay ready for review when that flag is on. If no tool can see the remote, it leaves the body and a create link. `dryRun` writes the body and skips the push and the create, even when the host omits a session id. The detect step may ask a local tool whether it can see the remote. An ask uses the caller session, an explicit `session`, the task's bound session, or the session brief.

14. **Clean up.** `task_close` or `/chief-close` applies the gates, removes the worktree when safe, checks the task off the session checklist, and deletes the per-task files, including `reports/<id>-pr.md`. An interrupted journal can be resumed with `/chief-recover closure <task-id>`, which calls the same close. A refusal leaves the task file and the journal in place. A dirty or unmerged worktree refuses the close and leaves those files. A squash merge counts as merged when the clean worktree's tree is already on the base. When the task records a pull request, a merged request counts as landed even if the local tree has moved or the local branch is missing. An open request, a request closed without merging, or a lookup that fails still refuses. By default it also writes one line to `paths.wiki/closed-tasks.md`. A high close needs a `Red:` line unless `features.seams` is `false`. The session brief survives until `brief_close` or `/chief-close-brief`. By default call `brief_retro` first, with one proposal or with `none` and a reason. Set `close.retro` to `false` to archive without that line. A mechanical miss in that retro becomes a check, not a paragraph. `brief_close` keeps the brief, removes `brief.md.bak` if checklist sync wrote that backup, and moves the folder to `archive/<key>/`. It then copies each settled `brief_decide` line into `paths.wiki/decisions.md` and each `## Terms` line into `paths.wiki/terms.md`. The line is dated. A claim about code cites the merged task commit, or the branch head if the branch is still there. The session transcript is not copied. A second `brief_close` does not write the same line again. With no decisions and no terms, that wiki write is skipped.

The first word after the label is the task id, except `[map]`, where it is the repo name.

`[lookup]` and `[gather]` are allowed on a task that is still waiting on a blocker. Closing a blocker does not start the next task.
