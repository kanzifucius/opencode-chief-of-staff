---
title: "Commands"
description: "The five slash commands and the /chief subcommands."
keywords: ["commands", "chief-init", "chief-close", "profile", "doctor", "recover"]
---

Five commands are registered. `/profile` is a routing control; the chief commands are always registered.

| Command | What it does |
| --- | --- |
| `/chief-init` | Creates what is missing and updates what is out of date: the state folder, the wiki, the worktrees folder, `.gitignore`, a `watcher.ignore` entry for the worktrees folder in the OpenCode config (edited in place, comments and order kept; skipped with a note when the folder is outside the home repo), `AGENTS.md`, `default_agent`, `.opencode/agents/`, and the glue skills `to-spec` and `to-tickets` under `.agents/skills/` when the project has none of that name, even if a global copy exists (a project skill is never overwritten). It warns when `grilling`, `tdd`, `code-review`, `pr` or `domain-modeling` skills are not installed; the chief prompt names them as preferred and carries a short fallback. It also keeps an `## Areas` list in `AGENTS.md` (between `<!-- chief:areas:begin -->` and `<!-- chief:areas:end -->`) in step with the area files (one line per area, using its `summary:` or the first sentence of its prose; each line also lists the area's repo names, and its `keywords:` when it has any; a `Deployed by:` list after the areas maps each repo with `deployedBy:` to its deployer, left out when none has one), notes areas that have no summary yet, leaves a hand-written `## Areas` section alone, and says how many area pointers are not cloned yet. It never clones: run `/chief clone` for that. It also warns about every routed (`agents.map`) or allowlisted (`agents.allow`) agent id that is missing from the host's agent list. Takes no arguments. Safe to re-run. |
| `/chief-audit [area]` | Audits the area files with the same checks as the `areas_audit` tool, and asks the chief to present the problems and the proposed edit for each affected area file. Nothing is written until you approve an edit. Pass an area name to audit one area. |
| `/chief-close [task-id]` | Closes a finished task with the same gates as `task_close`. Without an argument a multi-select form lists open tasks that belong to a session or have a worktree, pull request or report (a lone candidate is pre-ticked; none means it says so and stops). If the form times out it lists each candidate, why it counts as open, and the exact `/chief-close <task-id>` to run. Read-only `[lookup]` and `[map]` delegations leave no task record. An old orphaned record (no session, worktree, PR or report) is flagged by `task_status` and cleared with `/chief-close <task-id>`, which skips the wiki line. |
| `/profile [name]` | With no argument shows the active profile for this session. With a name, switches this session. See [Model routing](../guides/model-routing.md). |
| `/chief <subcommand>` | Shortcuts, below. |

## /chief subcommands

Each subcommand is declared once, with its arguments, and the dispatcher, the unknown-subcommand reply and the `/chief` description are all generated from that declaration.

| Subcommand | What it does |
| --- | --- |
| `/chief init` | Same as `/chief-init`. Takes no arguments. |
| `/chief clone [dry-run] [area-or-repo]` | Clones every missing sub-repo named in the area files, like `repo_clone`. A clone goes to the pointer's `path` exactly as written, even outside the home repo; a pointer with no `path` is reported as an area issue. Name an area or a repo to clone only that. `dry-run` lists what it would clone. Existing folders are left alone; one that is not a git repo, or whose `origin` differs from the pointer, is reported. Example clone URLs are skipped. Git never prompts for credentials, so a repo that needs a login fails with git's message. |
| `/chief close <task-id> [outcome…] [force]` | Same as `/chief-close`. Quote a multi-word outcome: `/chief close billing-fix "Merged the PR"`. Without a task id the open-task form asks. |
| `/chief close-session <session> [force]` | Archives a session, like `session_close`. Takes a slug or session key. Without one a pick list of open sessions asks. Add `force` to archive with open checklist tasks. |
| `/chief check <task-id>` | Close readiness: criteria, reported checks, review verdicts, findings and the next action. Applies the same completion and worktree checks as close without changing files. Adds a `Layout:` line when a Worktrunk worktree is off the `paths.worktree` layout. |
| `/chief explain <task-id>` | Blockers, the review and verify rules, and the routing profile facts for one active or archived task, then one next action. Does not write state. |
| `/chief doctor` | Read-only recovery report grouped by urgency. Takes no arguments. With `git.worktrees` set to `"worktrunk"` it also lists worktrees that sit off the `paths.worktree` layout, with the fix. |
| `/chief recover [checklist\|closure\|worktree\|orphan\|dependency] [task-id]` | Applies the recovery actions the doctor names, limited to one action or task when given. The long names `rebuild-checklist`, `resume-closure`, `reassociate-worktree`, `resolve-orphan` and `reconcile-dependency` also work. |

### How arguments are handled

- Arguments are split once, with quotes kept together, and checked against the subcommand's declaration before anything runs. A missing required value, an unknown option, an extra argument or a value outside an enum is refused with the usage line, the valid choices and a note that nothing ran.
- A task or session id is matched exactly first, then by unique prefix. An unknown id replies ``No task `x`; did you mean `y`?`` with the closest ids. An ambiguous prefix lists the candidates. This applies to `/chief close`, `/chief-close`, `/chief close-session`, `check`, `explain` and the optional task of `recover`.
- `/chief close` looks only at live tasks. `check`, `explain` and `recover` also match archived tasks.
- When a required id is missing, `check` and `explain` offer a pick list of open tasks, `close` offers its multi-select form, and `close-session` offers its session list. If no form can be shown, or none is answered, the reply is the usage line.
- Flags are the word `force`, `--force`, `force=yes` or `force=true`.

## Removed in 0.6.0

`/chief-check`, `/chief-explain`, `/chief-doctor`, `/chief-recover` and `/chief-close-session` are now `/chief` subcommands. `/chief-history` and `/chief-resume` are gone: use `/chief explain` for a task and `session_start` with `resume: true` to continue a session.
