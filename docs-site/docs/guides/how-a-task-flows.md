---
title: "How a task flows"
description: "The steps the chief takes from session brief to close."
keywords: ["task flow", "brief", "worktree", "review", "close"]
---

The chief does these in order. Code checks each one. Optional gates stay off unless you turn them on.

``` mermaid
flowchart TD
  A[brief_ensure] --> B[Optional grill]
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

1. **Session brief.** `brief_ensure` creates or loads `<stateDir>/sessions/<key>.md`. Pass a durable `slug` so a later chat can `brief_resume`. Fill Goal and Scope. Record settled decisions with `brief_decide`. Mark the grill with `brief_grill` when the user confirms, or skip with a one-line reason. When `features.grill` is on, a chief-session `task_open` refuses until that mark is `confirmed` or `skipped`. `brief_ensure` does not start the grill.

2. **Name.** `task_open` with a short title, runnable `doneWhen`, and `ac`. A leading `Done when:` on `doneWhen` is stripped before the value is stored. The checklist then renders one `Done when:` prefix. It allocates a readable id such as `billing-fix-invoice`. The same id keys the worktree and close. With `features.spec` on, a second task on that brief refuses until `spec_write` has written the spec and Testing decisions lists at least one seam, and until `ticket_approve` has accepted a draft. A single known fix does not need either. Optional `kind: bug` marks a defect. Optional `blockedBy` lists task ids that must finish first.

3. **Size.** `task_size` with the task id and candidate files. The result says light or heavy. More than `sizing.lightMaxTokens` (default 30,000) is heavy. Tokens are bytes divided by four.

4. **Map**, optional. For an unfamiliar sub-repo, scout `[map] <repo>` surveys layout and calls `repo_map`. Gather does not require a map.

5. **Gather**, if heavy. A scout replies with paths read, what it found, and what it ruled out. It does not write a file and does not choose the next step.

6. **Complexity and stakes**, if you still use them as notes. `task_complexity` maps three facts to `low`, `normal`, or `high`. `task_stakes` records `low` or `high`. In profile routing, neither chooses the model. After a low complexity and low stakes rating, both tools tell the chief to send `[impl]`. In tier routing, the implement label must match the rating, and `[impl/*]` is refused until stakes are set. When `features.prototype` is on and `design_choice` is true, `[impl]` refuses until `task_prototype` records a verdict.

7. **Worktree.** `task_worktree` with the task id and the sub-repo. It fetches `origin` and branches from `origin/<default branch>` unless you pass `base`. With `features.installDeps` on, it then installs dependencies and records pass or fail.

8. **Brief slice.** Goal and Scope stay on the session brief. Done when and AC live on the task. Do not write new `<stateDir>/briefs/<id>.md` files. Call `brief_migrate` once if open legacy briefs remain.

9. **Implement.** In profile routing send `[impl] <id>`. The older `[impl/low]`, `[impl/normal]`, and `[impl/high]` labels stay valid and are rewritten to `[impl]`. When `features.bugLoop` is on, a `kind: bug` task must already have a failing Done when command: call `task_verify`, or run one Done when command and call `task_bug_loop`. The worker session is moved into the worktree. In tier routing with `features.chiefSelfImpl`, a low-complexity, low-stakes task is implemented by the chief, and `[impl/*]` is refused. Profile routing does not use that self-impl refusal.

10. **Review.** `[review] <id>` starts a fresh reviewer session in the same worktree. When `features.reviewAxes` is on, send `[review/standards]` and `[review/spec]` instead. `[review]` is then refused. After review, findings become `pending`.

11. **Confirm findings.** Before `[escalate]` or a repair `[impl]`, send scout `[lookup]` to re-read cited paths, then `task_findings` with `confirmed` (file:line citations), `not-reproduced`, or `none`.

12. **Verify.** `task_verify` runs that task's Done when commands in the worktree and records `pass` or `fail`. A command that exits 0 and reports that it ran no checks is not a pass. The tool refuses and leaves the previous verify result unchanged. It does not mark the task done. In profile routing, close and `task_pr` need a pass on every task. In tier routing, that requirement applies to high or high-stakes tasks.

13. **Pull request.** When the work is done and the gates are clear, call `task_pr` or send `[pr] <id>` to `pr-creator`. Both tools are direct on the home instance and on the worktree instance, so `pr-creator` calls `task_pr` by name from the worktree. A `[pr]` reply that says blocked or needs-decision leaves implementation `status` as `done` and records `pr_status`. `task_pr` still checks review, findings, and verify. A finished review does not restore `needs-decision` from the implement report. If `task_pr` still refuses that status, replace the report status line with `status: done`, call `task_status`, then call `task_pr` again. Ask the user before you pass `force`. It does not refuse because that later report was blocked. It pushes the task branch only, never force, never `main` or `master`. It then uses the pull request tool that can see the remote: `gh`, `az`, or `glab`. The request is ready for review unless you set `pr.draft` to `true`. Pass `ready` to stay ready for review when that flag is on. If no tool can see the remote, it leaves the body and a create link. `dryRun` writes the body and skips the push and the create, even when the host omits a session id. The detect step may ask a local tool whether it can see the remote. An ask uses the caller session, an explicit `session`, the task's bound session, or the session brief.

14. **Clean up.** `task_close` or `/chief-close` applies the gates, removes the worktree when safe, checks the task off the session checklist, and deletes the per-task files, including `reports/<id>-pr.md`. A dirty or unmerged worktree refuses the close and leaves those files. By default it also writes one line to `paths.wiki/closed-tasks.md`. The session brief survives until `brief_close` or `/chief-close-brief`. When `close.retro` is on, call `brief_retro` first. A mechanical miss in that retro becomes a check, not a paragraph. `brief_close` keeps the brief file and removes `sessions/<key>.md.bak` if checklist sync wrote that backup. It then copies each settled `brief_decide` line into `paths.wiki/decisions.md` and each `## Terms` line into `paths.wiki/terms.md`. The line is dated. A claim about code cites the merged task commit, or the branch head if the branch is still there. The session transcript is not copied. A second `brief_close` does not write the same line again. With no decisions and no terms, that wiki write is skipped.

The first word after the label is the task id, except `[map]`, where it is the repo name.

`[lookup]` and `[gather]` are allowed on a task that is still waiting on a blocker. Closing a blocker does not start the next task.
