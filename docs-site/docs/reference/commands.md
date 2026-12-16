---
title: "Commands"
description: "The four slash commands and the /chief subcommands."
keywords: ["commands", "chief-init", "chief-close", "profile", "doctor", "recover"]
---

Four commands are registered. `/profile` is a routing control; the chief commands are always registered.

| Command | What it does |
| --- | --- |
| `/chief-init` | Creates what is missing and updates what is out of date: the state folder, the wiki, `.gitignore`, `AGENTS.md`, `default_agent`, `.opencode/agents/`, and the glue skills `to-spec` and `to-tickets` under `.agents/skills/` when the project has none of that name, even if a global copy exists (a project skill is never overwritten). It warns when `grilling`, `tdd`, `code-review`, `pr` or `domain-modeling` skills are not installed; the chief prompt names them as preferred and carries a short fallback. Takes no arguments. Safe to re-run. |
| `/chief-close [task-id]` | Closes a finished task with the same gates as `task_close`. Without an argument a multi-select form lists open tasks that belong to a session or have a worktree, pull request or report (a lone candidate is pre-ticked; none means it says so and stops). If the form times out it lists each candidate, why it counts as open, and the exact `/chief-close <task-id>` to run. Read-only `[lookup]` and `[map]` delegations leave no task record. An old orphaned record (no session, worktree, PR or report) is flagged by `task_status` and cleared with `/chief-close <task-id>`, which skips the wiki line. |
| `/profile [name]` | With no argument shows the active profile for this session. With a name, switches this session. See [Model routing](../guides/model-routing.md). |
| `/chief <subcommand>` | Shortcuts, below. |

## /chief subcommands

| Subcommand | What it does |
| --- | --- |
| `/chief init` | Same as `/chief-init`. |
| `/chief close <task-id>` | Same as `/chief-close <task-id>`. |
| `/chief close-session [slug]` | Archives a session, like `session_close`. Without a slug a pick list asks. Add `force` to archive with open checklist tasks. |
| `/chief check <task-id>` | Shows criteria, reported checks, review verdicts, findings and the next action. Applies the same completion and worktree checks as close without changing files. |
| `/chief explain <task-id>` | Explains blockers, the review and verify rules, and the routing profile facts for one active or archived task, then recommends one next action. Does not write state. |
| `/chief doctor` | Read-only report of recovery actions grouped by urgency. Takes no arguments. |
| `/chief recover [checklist\|closure\|worktree\|orphan\|dependency] [task-id]` | Applies the recovery actions the doctor names. |

## Removed in 0.6.0

`/chief-check`, `/chief-explain`, `/chief-doctor`, `/chief-recover` and `/chief-close-session` are now `/chief` subcommands. `/chief-history` and `/chief-resume` are gone: use `/chief explain` for a task and `session_start` with `resume: true` to continue a session.
