---
title: "Commands"
description: "Slash commands, the task board, and the session sidebar."
keywords: ["chief-init", "chief-close", "chief-board", "profile", "sidebar"]
---

`/profile` registers on every server setup, including when `features.init` is off. `/chief-init`, `/chief-close`, `/chief-close-brief`, and `/chief` register only when `features.init` is on. Those init commands register before agent transforms, so a later throw cannot leave `/chief-init` unregistered.

| Command | What it does |
| --- | --- |
| `/profile` | With no argument, shows the active profile for this session, its chief, scout, worker, reviewer, and prCreator models, and `models.profileOrder`. With a name, switches this session to a complete profile from `models.profiles` and `models.profileOrder`. An unknown name is refused and the reply lists the valid names. The override is stored per session under the state folder. A new session falls back to `models.profile`. Tier routing refuses the switch. |
| `/chief-init` | With no flags, detects the project, asks you to confirm it, asks where and what to install, previews the file plan, and writes only after you confirm. Cancel or a timeout writes nothing. A run that passes `--yes`, `--no-ask`, `--permissions`, or `--scope` keeps the previous formless or single-form path. Flags: `--dry-run` (prints the proposal and the file plan, and writes nothing), `--dry-run --ask` (asks the wizard, then prints the plan and writes nothing), `--yes`, `--no-ask`, `--scope local` or `global`, `--permissions accept`, `strict`, or `keep`, `--ecosystem accept` or `strict`, `--agents` (comma-separated; chief is always included), `--profile` (a profile name, or `keep`), `--area sample`, `keep`, or `name:repo:path:url`, `--repos`, and `--worktree`. `--no-ask` still needs `--permissions`. A form that cannot be shown writes nothing and names `/chief-init --no-ask --permissions keep --scope local`. Re-run modes: `skip` (default), `merge`, `overwrite`. A mode with no other flag still opens the wizard, and the mode is the form default. `overwrite` replaces agent prompts and templates after a `.bak` copy. It never touches wiki, areas, or briefs. See [project type detection](../guides/project-detection.md) and [role-permission confirmation](../guides/role-permissions.md). |
| `/chief-close` | Same gates as `task_close`. Pass a task id, optional outcome, and `force`. Without an argument, a multi-select form lists remaining task files. Tick one or more. Each ticked task is closed on its own, and the reply says which closed and which were refused. If none remain, it says so. |
| `/chief-close-brief` | Same behaviour as `brief_close`, including the wiki copy of settled decisions and terms. Pass a slug, optional `force`. Without an argument, a pick list of open briefs asks. |
| `/chief` | Dispatcher. `/chief close`, `/chief close-brief`, and `/chief init` match the hyphenated commands. An unknown subcommand gets an explicit reply listing the valid forms. |
| `/chief-board` | TUI slash command. Aliases `/chief-tasks` and `/board`. Opens the kanban task panel. Registered by the `./tui` plugin, not the server plugin. |

Prompt args skip the pick lists. Every exit path still replies, including cancel and timeout.

The slash commands run in the server plugin, which cannot show a toast. Live feedback is a session notice. OpenCode shows that notice only when `description` is set, and the notice row shows the description. `/chief-init` posts `Starting /chief-init.` immediately. A bare run then notices detection, each wizard form, the plan preview, and the write. A flagged run keeps the earlier notices for the home write, the install form, agent writes, project detection, and the permission form. The final report follows. A form wait is not silent: the asking notice stays on the timeline until the form is answered or times out. Progress notices set `resume: false`, so they do not start a model turn. The final reply still wakes the session. `/chief-close` and `/chief-close-brief` do the same before a long close or archive, and before the pick-list form. `/profile` is a short reply and does not need step notices. A failure is posted as its own notice, including a form that could not be shown.

The TUI install prompt asks the same choices as `/chief-init` with dialogs: the detected project, permissions, scope, mode, pr-creator, profile, areas, and paths. It shows the file plan, then writes only after you confirm. Cancel writes nothing. A toast shows the final report. It cannot switch the live default agent, so a new session picks up `chief`. The slash command stays the full wizard, including the agent multiselect.

## Task panel

Open the board with `/chief-board`, `keys.board` (default `ctrl+shift+b`), or the command palette entry **Chief of staff tasks** (`chief.board`).

The first screen is a kanban board: Queued, Running, Blocked, Decide, Review, Done. Cards show title, load, complexity, stakes, branch, ahead, blocker ids, and flags for a finished review, pending findings, an open pull request, or a pushed branch without a PR. A task waiting on a blocker stays in Queued. The Blocked column is worker-reported `status: blocked`. A `[pr]` child that reports blocked records `pr_status` and leaves the card in Done when the implement step already finished.

Enter opens the task slice (Goal, Scope, Done when, AC). `i` runs the install prompt. When the TUI knows the active chief session and tasks are bound, the board filters to that session.

The palette also has **Chief of staff status** (`chief.status`): a short strip of open, decide, blocked, and active counts.

## Sidebar

With `sidebar.enabled` on, the plugin appends a session sidebar: brief title and Goal, checklist, active agents, worktrees, spend, and attention. Shortcuts are scoped to the sidebar so they do not steal Enter from the prompt. With `sidebar.footerStatus` on, the same strip appends to the home footer.

The panel and sidebar only read the working-state folder. They do not route, and they do not write briefs or the task record. After `task_close`, closed tasks no longer appear.
