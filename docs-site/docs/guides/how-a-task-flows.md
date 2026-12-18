---
title: "How a task flows"
description: "Grill, spec, tickets, implement, review, pull request and close."
keywords: ["task flow", "grill", "spec", "tickets", "session", "worktree", "review", "close"]
---

The chief works in seven stages: grill, spec, tickets, implement, review, pull request and close. Code checks each one. The chief prompt holds only the routing rules, the label table and a one-line step list. The tool that starts each stage (`session_start`, `ticket_draft`, `task_worktree`, `task_verify` and `task_findings`, `task_pr`, `task_close`) returns that stage's rules in its reply, and names the skill the chief prefers, so the flow works without the skill. The workflow flags below are on by default. An explicit `false` turns that step off. See [Configuration](../reference/configuration.md) for the full default path and the key that turns each flag off.

``` mermaid
flowchart TD
  A[session_start] --> B["Grill: session_decide"]
  B --> C["Spec: spec_write"]
  C --> D["Tickets: ticket_draft, ticket_approve"]
  D --> E["task_worktree"]
  E --> F["[impl] worker"]
  F --> G["Review: standards and spec"]
  G --> H[task_findings and task_verify]
  H --> I[task_pr]
  I --> J[task_close]
  J --> K[session_close]
```

## Skills

The chief prefers `grilling` and `domain-modeling` (grill), `to-spec`, `to-tickets`, `tdd` (implement), `code-review` and `pr`. The plugin ships only the thin glue skills `to-spec` and `to-tickets`, which call `spec_write`, `ticket_draft` and `ticket_approve`. `/chief-init` copies them to `.agents/skills/` when the project has none of that name (a global copy does not count), never overwrites one in the project, and warns when `grilling`, `tdd`, `code-review`, `pr` or `domain-modeling` are not installed.

## 1. Grill

`session_start` creates or loads `<stateDir>/sessions/<key>/spec.md`, the readable session document (no state in it: the session record lives in the `sessions` table of `chief.sqlite`; the file holds Problem, Solution, Decisions, Terms, the spec sections, the tickets and the generated checklist). Pass a durable `slug` so a later chat can attach with `session_start` (`resume: true` takes the latest open session). Pass `problem` and `solution`, or fill those two sections.

The chief grills the user in rounds and records each answer with `session_decide`. Pass `term` and `definition` and the term is written to `GLOSSARY.md` in `paths.wiki` at once. Pass `adr: true` and the decision is written as `adr/NNNN-slug.md` there at once. Then `session_decide` with `grill` marks the session `confirmed` or `skipped`. Skip with a one-line reason for a single known fix. By default a chief-session `task_open` or `ticket_approve` refuses until the session is marked. `session_start` does not start the grill. Set `features.workflow` to `"light"` to open without that mark.

## 2. Spec

`spec_write` fills Problem, Solution, Implementation decisions, Testing decisions (with at least one `Seam:` line) and Out of scope in the session document, in place. A second task refuses, and so does `ticket_approve`, until the spec has a seam. A single known fix needs no spec.

## 3. Tickets

`ticket_draft` stores the proposed split under `## Tickets`, one `NN-slug` block per ticket: Title, What to build, Blocked by, Acceptance criteria, Done when and Status. Nothing is opened yet, so the chief can quiz the user and redraft. `ticket_approve` marks the list approved and opens every ticket as a task, in blocker order, with `blockedBy` wired to the new task ids. Each ticket then shows `Status: open: <task>`. A re-run opens only tickets without a task. A single known fix skips tickets: `task_open` with a short title, runnable `doneWhen`, and `ac` opens one task. A leading `Done when:` on `doneWhen` is stripped. The task id, such as `billing-fix-invoice`, keys the worktree and close. Optional `kind: bug` marks a defect. Every task needs both review axes finished and a verify pass before close or a pull request; `force` skips the verify gate. A `stakes` argument from older prompts is accepted and ignored.

## 4. Implement

**Map**, optional. For an unfamiliar sub-repo, scout `[map] <repo>` surveys layout and calls `repo_map`.

**Worktree.** `task_worktree` with the task id and the sub-repo. It always fetches `origin` and branches from `origin/<git.statusBase>` (default `origin/main`). An optional `base` may only name that same status branch; any other base is refused. With `git.worktrees` set to `"worktrunk"`, it also ensures each clone has a Worktrunk `copy-ignored` post-start hook and copies gitignored files (such as `.env`) into a newly created worktree. With `features.installDeps` on, it then installs dependencies and records pass or fail.

**Session slice.** Problem and Solution stay on the session. Done when and AC live on the task.

**Implement.** Send `[impl] <id>`. The older `[impl/low]`, `[impl/normal]`, and `[impl/high]` labels are no longer advertised; they are still accepted and rewritten to `[impl]`. A `kind: bug` task gets a note in the handoff: run a Done when command and see it fail first. The plugin does not enforce it. Implement and review also wait until each `blockedBy` task is done or archived as completed. Implement does not wait for seams. The worker session is moved into the worktree. The chief favours the worker for product work, even though it has broad rights on the home repo.

## 5. Review

`[review]` is always refused. Send `[review/standards] <id>` and `[review/spec] <id>`. Each starts a fresh reviewer session in the same worktree. That session may write its axis report and no other file. `task_status` shows each axis as `pending`, `running`, `passed`, `changes-requested`, `inconclusive` or `failed`. A reviewer can use `task_submit`: `done` with no issues passes, mandatory issues request changes, advisory-only issues still pass, `blocked` fails and `needs-decision` without issues is inconclusive. The verdict comes only from `task_submit`; nothing is read out of the report or the reply text. A reviewer that never submits is `inconclusive`. Criterion checks come only from the `checks` in `task_submit`, and an `@criteria` item with no passing check stays pending. Once both axes pass or request changes, findings become `pending`. Investigate requested changes with `task_findings`, repair confirmed issues and rerun each stale axis. Both axes must pass for normal delivery. Each new worktree review records HEAD, staged and unstaged changes and non-ignored untracked files when the reviewer starts. Workflow files in the configured state directory are excluded. If the implementation changes during or after review, or Git cannot check it, `task_status` marks the affected review `stale`. Repeat each stale review before confirming findings, repairing, opening a pull request or closing. Unchanged approvals still count. Older records without a revision retain their previous meaning.

**Skip review.** For a low-risk task (docs-only, typo, comment, config value, or a single-line fix with a passing `task_verify`) the chief can call `task_review_skip` with a one-line reason instead of sending reviewers. No user confirmation is needed. The reason is recorded on the task and shown in `task_status`, the board, `/chief explain` and the task file. `task_close` and `task_pr` then treat review as settled, though `task_verify` still has to pass. The skip is refused once a review has started or findings exist, and later `[review/*]` sends are refused until `task_review_skip` with `clear: true` removes it.

**Confirm findings.** Before `[escalate]` or a repair `[impl]`, send scout `[lookup]` to re-read cited paths, then `task_findings` with `confirmed` (file:line citations), `not-reproduced`, or `none`.

**Verify.** `task_verify` runs that task's Done when commands in the worktree and records `pass` or `fail`. A command that exits 0 and reports that it ran no checks is not a pass. The tool refuses and leaves the previous verify result unchanged. It does not mark the task done. A repeat call returns the recorded pass without re-running when the worktree (commits, uncommitted and untracked files) and the commands are unchanged; `fresh: true` forces a re-run. Close and `task_pr` need a pass on every task, and `task_pr` refuses a pass recorded before the worktree last changed.

## 6. Pull request

When the work is done and the gates are clear, call `task_pr` or send `[pr] <id>` to `pr-creator`. Both tools are direct on the home instance and on the worktree instance, so `pr-creator` calls `task_pr` by name from the worktree. A `[pr]` reply that says blocked or needs-decision leaves implementation `status` as `done` and records `pr_status`. `task_pr` still checks review, findings, and verify. A finished review does not restore `needs-decision` from the implement run. If `task_pr` still refuses that status, settle the decision (a new implement run that submits `done` clears it), call `task_status`, then call `task_pr` again. Ask the user before you pass `force`. It does not refuse because that later report was blocked. It pushes the task branch only, never force, never `main` or `master`. It then uses the pull request tool that can see the remote: `gh`, `az`, or `glab`. The request is ready for review unless you set `pr.draft` to `true`. Pass `ready` to stay ready for review when that flag is on. If no tool can see the remote, it leaves the body and a create link. `dryRun` writes the body and skips the push and the create, even when the host omits a session id. The detect step may ask a local tool whether it can see the remote. An ask uses the caller session, an explicit `session`, the task's bound session, or the session.

## 7. Close

`task_close` or `/chief-close` applies the gates, removes the worktree when safe, checks the task off the session checklist, and deletes the per-task files, including `reports/<id>-pr.md`. An interrupted journal can be resumed with `/chief recover closure <task-id>`, which calls the same close. A refusal leaves the task file and the journal in place. A dirty or unmerged worktree refuses the close and leaves those files. A squash merge counts as merged when the clean worktree's tree is already on the base. When the task records a pull request, a merged request counts as landed even if the local tree has moved or the local branch is missing. An open request, a request closed without merging, or a lookup that fails still refuses. It records the task's title, Done when, outcome and pull request URL on its history record; it writes nothing to the wiki. The session survives until `session_close` or `/chief close-session`. By default pass `retro` (one proposal) or `retroNone` (a reason) to `session_close`. Set `close.retro` to `false` to archive without that line. A mechanical miss in that retro becomes a check, not a paragraph. `session_close` marks the session closed and moves the folder to `archive/<key>/`. It then copies each settled `session_decide` line into `paths.wiki/decisions.md` and each `## Terms` line into `paths.wiki/GLOSSARY.md` (terms and ADRs passed to `session_decide` during the grill are already written, and are not repeated). The line is dated. A claim about code cites the merged task commit, or the branch head if the branch is still there. The session transcript is not copied. A second `session_close` does not write the same line again. It also appends one block to `paths.wiki/closed-tasks.md`, headed by the session title and date, with a line for each task the session closed (title, Done when, outcome, pull request URL). A second close does not repeat the block. With no decisions, terms or closed tasks, that wiki write is skipped.

The first word after the label is the task id, except `[map]`, where it is the repo name.

`[lookup]` is allowed on a task that is still waiting on a blocker. Closing a blocker does not start the next task.

## Worktrunk layout

With `git.worktrees` set to `"worktrunk"`, `task_worktree` passes the target path (`paths.worktree`, default `{repo}/{task}`, under `paths.worktrees`) to `wt switch --path`. If your `wt` has no `--path` (the flag is experimental; v0.80.0 lacks it), the plugin passes `--config-set 'worktree-path = "<absolute path>"'` instead. If it has neither, `task_worktree` stops and tells you to upgrade Worktrunk or use `git.worktrees = "git"`. The support check runs once per command.

A manual `wt switch` uses Worktrunk's own `worktree-path` (default `{{ repo_path }}/../{{ repo }}.{{ branch | sanitize }}`), so it can land somewhere else. `/chief doctor` lists such worktrees of managed clones under "Worktree layout", and `/chief check <task>` adds a `Layout:` line when the task's own worktree is off the layout. Each warning names the expected path and the fix:

- `wt -C <clone> step relocate` moves the worktrees to the expected paths.
- When the layout can be written as a template, a `[projects."<host/owner/repo>"]` block with `worktree-path` to paste into your Worktrunk user config (`~/.config/worktrunk/config.toml`), so later manual switches land on the layout. `worktree-path` is read only from user config, never from a project's `.config/wt.toml`, so the plugin does not write it. It does not edit your config.

Worktrunk only knows the branch, so `{task}` can be written as `{{ branch | sanitize }}` only when the branch name is the task id (`paths.branch` set to `{task}`). With another branch template there is no snippet, and only the plugin places worktrees correctly.

## Default Done when from area checks

`task_open` accepts an optional `repo`. When `doneWhen` is omitted and that repo's area entry has `checks`, the checks become the Done when (backticked if needed). `task_worktree` does the same for a task whose Done when is blank or not runnable. An explicit `doneWhen` is never replaced, and with neither the open is refused. `ticket_draft` still requires `doneWhen`.

## Area context in delegations

When a delegation for a task runs in a worktree of a repo that an area file lists, the plugin adds an `Area context:` block after the worktree line. It names the area and its file, then the repo's `purpose`, `notes`, `checks`, `setup`, `deployedBy` and `release` from the area front matter. Workers and reviewers therefore see slow-changing repo facts, such as where it is deployed or how to check it, without reading the area files. A line is left out when its value is missing, and a repo with no area gets no block.
