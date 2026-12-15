---
title: "What this plugin is"
description: "A short introduction to the chief of staff plugin for OpenCode V2."
keywords: ["opencode", "chief of staff", "plugin", "subagents", "worktrees"]
---

The chief of staff pattern puts one coordinating agent in a home repo. That agent sizes, rates, and routes each piece of work. Scouts look things up. Workers implement inside a worktree of a product repo. Reviewers read the change and write only their report.

This package is an [OpenCode](https://opencode.ai) V2 plugin for that pattern. The rules that matter sit in code. A delegation that skips a step is rejected, and the error says what to do next.

!!! info
    Version 0.1.3. It needs OpenCode V2. It was developed on 2.4.5 and does not work on V1. It has not been run on GitHub Copilot models.

## Why use it

Without the plugin, the pattern lives in prompts. Prompts get skipped. With the plugin:

- Every new `subagent` call starts with a class label such as `[impl]` or `[lookup]`.
- A model passed by the caller is dropped. Routing picks the model.
- Implement and review children are moved into the task worktree before their first model request, so the sub-repo `AGENTS.md` and skills load.
- Agent shells cannot `git push` by default. Only `task_pr` may push a task branch.

## The four roles

| Agent | Job |
| --- | --- |
| `chief` | Triage, delegate, track status, report. Has broad rights on the home repo; favours sub-agents for implementation. |
| `scout` | Finds and reads. Replies to the chief. Does not change product code. |
| `worker` | Implements one task in one worktree. |
| `reviewer` | Reviews the change against the brief. Writes only its axis report. |

`pr-creator` is registered by default. It writes a pull request body and calls `task_pr` by name. `task_pr` opens the request ready for review unless `pr.draft` is `true`.

## Home-repo layout

Start OpenCode in the home repo. Product clones live under `repos/` (or the folders you set in `paths.repos`). Working state lives in `.chief/` and is gitignored. Wiki and area notes are committed.

```text
home/
  opencode.jsonc
  .chief/                 session briefs, tasks, reports, worktrees, chief.sqlite
  wiki/                   long-lived notes, including decisions and terms from brief_close
  areas/                  area files with repo metadata
  repos/
    payments-api/         a clone
    payments-api.wt/billing-fix-invoice/   that task's worktree
```

## Next

- [Quick start](quickstart.md) — install, add a minimal config, and run `/chief-init`.
- [How a task flows](guides/how-a-task-flows.md) — the steps the chief takes, in order.
- [Standing tools](guides/project-detection.md) — the shell tools init can grant a reviewer (the worker uses broad shell instead).
- [Role-permission confirmation](guides/role-permissions.md) — the rules init proposes, including `pr-creator`.
