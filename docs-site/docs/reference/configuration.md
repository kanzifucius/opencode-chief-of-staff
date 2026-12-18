---
title: "Configuration"
description: "Grouped plugin options, defaults, and short examples."
keywords: ["config", "options", "features", "models", "paths"]
---

Defaults live in `src/config/resolve.ts`. Options are grouped only. A flat top-level key such as `push` or `wikiPath` is ignored and warns once at startup, naming the grouped path. The internal config object stays flat.

### Workflow history

Set `features.historyDays` to a positive whole number to remove workflow events older than that many days on the next append. The default (`0`) keeps events indefinitely. Expiry leaves run records and terminal task archives intact.

Each event in `<stateDir>/chief.sqlite` records a UTC timestamp, actor (chief or session), task, run ID when applicable, action and reasons. Events cover lifecycle changes, routing choices and review outcomes. Concurrent writers insert by event id and ignore duplicates. State and event writes are separate, so an interruption between them can leave a gap. A later retry of the same route, start, or submit republishes a missing event without adding a second one. Task field changes are not backfilled once the stored row already matches. Task and run records remain authoritative. `/chief explain <task-id>` reads the task record, the review rules, and the profile routing facts, including the latest routing event when one exists. `/chief recover` applies the `reconcileProject` remedies and summarises each write or each record it left in place. See [Commands](commands.md).

`sidebar` is both a group and a former flat flag. Only the object form is read.

## Features

| Option                                                                               | Default  | Meaning                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features.workflow`                                                                  | `"full"` | `"full"` turns on the grill gate (chief-session `task_open` refuses until the grill is confirmed or skipped) and the spec and ticket tools (`spec_write`, `ticket_draft`, `ticket_approve`; a second `task_open` needs a spec seam, and `ticket_approve` needs the spec before it opens the tickets). `"light"` turns all three off. A one-line skip is enough for a single known fix. |
| `features.sessions`, `features.worktrees`, `features.continuation` | `true`   | Switch a part off with `false`. Areas are always on; `features.areas` is no longer read.                                                                                                                                                                                                                                                        |
| `features.briefs` (renamed)                                                          |          | Now `features.sessions`. The old key is ignored silently.                                                                                                                                                                                                                                                                                                                              |
| `features.continuationRetries`                                                       | `2`      | Idle steers before `needs-decision`. `0` marks on the first idle.                                                                                                                                                                                                                                                                                                                      |
| `features.historyDays`                                                               | `0`      | Days to keep workflow events. `0` keeps them. A positive whole number removes older events on the next append. Run records and terminal archives stay.                                                                                                                                                                                                                                 |
| `features.installDeps`                                                               | `false`  | After `task_worktree`, install dependencies. A failed install refuses implement and review until you call `task_worktree` again.                                                                                                                                                                                                                                                       |

Parts are on when the key is omitted. An explicit `false` (or `"light"` for the workflow) wins.

```jsonc
"features": { "workflow": "light" },
"close": { "retro": false }
```

## Default path

The default session uses this path. `/chief-init` does not write these flags. Omitting them leaves them on.

1. `session_start`, then grill. Confirm with `session_decide` and `grill: confirmed`, or skip with a one-line reason for a single known fix.
2. First `task_open`. A second task needs `spec_write` with a Testing decisions seam. A breakdown goes through `ticket_draft` and `ticket_approve`, which opens the tasks.
3. Optional map.
4. Worktree. A `kind: bug` task must fail Done when once before implement.
5. Implement a ready task. An unsatisfied dependency waits. Implement does not wait for seams.
6. `[review/standards]` and `[review/spec]`, then `task_findings`.
7. `task_verify`, then `task_pr`.
8. `task_close`.
9. `session_close` with `retro` (one proposal) or `retroNone` (a reason). Close copies settled decisions and `## Terms` into the wiki.

Set `features.workflow` to `"light"` to drop the grill and spec gates, or `close.retro` to `false` to drop the retro. Dependency waiting (`blockedBy`) is always on.

## Models

| Option                       | Default                                                                             | Meaning                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `models.profile`             | `"balanced"`                                                                        | Starting profile. `/profile` can override it for one session. A session with no override uses this name.                                                                                                                                                                                                                                                                                                             |
| `models.profileOrder`        | `economy`, `balanced`, `careful` (built-in; the example sets `economy`, `balanced`) | Order used after a failed verify.                                                                                                                                                                                                                                                                                                                                                                                    |
| `models.profiles`            | built-in `economy`, `balanced`, `careful`                                           | Map of profile name to required `chief`, `scout`, `worker`, and `reviewer`, plus optional `prCreator`. An omitted `prCreator` uses that profile's worker model. Omitted profiles use the code's built-in set, which names `github-copilot/tier-*` aliases you must define; the tested example in [Model routing](../guides/model-routing.md) sets two profiles explicitly. An explicit incomplete map refuses setup. |
| `models.maxStrongPerSession` | `0`                                                                                 | Count of `[impl]` and `[escalate]` delegations per chief session while the task is on the last name in `models.profileOrder`. `0` means unlimited.                                                                                                                                                                                                                                                                   |
| `models.liveCapture`         | `true`                                                                              | Record the model from the resolve and request hooks.                                                                                                                                                                                                                                                                                                                                                                 |
| `models.strictActual`        | `"refuse"`                                                                          | Mismatch marks `needs-decision` and blocks further routed work. `"flag"` marks only. `"off"` records only.                                                                                                                                                                                                                                                                                                           |
| `models.strictTiers`         | `"refuse"`                                                                          | Startup abort when a required profile model is missing and the live list is ready. `"off"` warns only.                                                                                                                                                                                                                                                                                                               |

```jsonc
"models": {
  "profile": "balanced",
  "strictTiers": "refuse",
  "strictActual": "refuse",
  "maxStrongPerSession": 0
}
```

See [Model routing](../guides/model-routing.md) for the profile example.

## Permissions

| Option | Default | Meaning |
| ------ | ------- | ------- |

## Agents

Options are grouped. Flat top-level keys are not read.

| Option             | Default | Schema                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents.map`       | `{}`    | Object. Keys are class labels matching `[a-z][a-z0-9/-]*`, with or without brackets (`[azdo]` or `azdo`). A string value is the agent id (`[a-z][\w-]*`). An object value is `{ "agent": string, "work"?: boolean, "model"?: string }`. Custom labels default `work` to false. `impl` and `review` keys default `work` to true unless `work` is false. A non-empty `model` pins that model and fails closed if it is missing. A map with no pin uses the profile role model when the label has a role, or the agent model for a custom label. Default `[pr]` maps to `pr-creator` when `agents.prCreator` is on. |
| `agents.allow`     | `[]`    | Array of agent id strings. Those ids may run under `[agent/<name>]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `agents.discover`  | `true`  | Boolean. When true, eligible user agents (`mode` `subagent` or `all`, not hidden, not built-in) join the pass-through allowlist and the chief label table.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `agents.prCreator` | `true`  | Register `pr-creator` and the default `[pr]` map.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

`azdo` in the examples is an agent defined in OpenCode, outside this plugin. The map only routes to that existing id. A mapped label such as `[azdo]` is accepted once that key is in `agents.map`. Without a map entry, an unknown label is refused. The error names `agents.allow`, `agents.discover`, and `agents.map`.

```jsonc
"agents": {
  "map": {
    "[azdo]": "azdo",
    "pr": { "agent": "pr", "work": true, "model": "openai/gpt-5.3-codex" }
  },
  "allow": ["docs"],
  "discover": true
}
```

The built-in agents are the files `/chief-init` copies into `.opencode/agents/`. Edit the copy to change a prompt or its permissions. A rerun of `/chief-init` replaces it with the packaged version, so keep lasting changes in a differently named agent file and map it with `agents.map`.

## Git and pull requests

| Option           | Default           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git.push`       | `"deny"`          | `"deny"` refuses `git push` from the chief agent's shell. Other agents are not guarded. `"ask"` prompts. `"allow"` lets it through. Does not control `task_pr`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `git.statusBase` | `"main"`          | Branch name used as `origin/<statusBase>` when creating a worktree, and as the fallback `task_status` compares with when the task has no stored base.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `git.worktrees`  | `"git"`           | `"git"` or `"worktrunk"`. Worktrunk needs `wt` on `PATH`, or `git.worktrunk`. It does not fall back to git. When set to `"worktrunk"`, `task_worktree` writes a `post-start` `wt step copy-ignored` hook into each clone's `.config/wt.toml` (idempotent) and runs that step after creating a worktree, so gitignored files such as `.env` are copied even though agent switches use `--no-hooks`. The plugin places each worktree on the `paths.worktree` layout with `wt switch --path`. A `wt` build without `--path` (such as v0.80.0) gets the same literal path through `--config-set 'worktree-path = "<path>"'`; a build with neither is refused. `/chief doctor` and `/chief check` warn about worktrees that sit off the layout (see [How a task flows](../guides/how-a-task-flows.md#worktrunk-layout)). |
| `git.worktrunk`  | `""` (means `wt`) | Path or command for the Worktrunk binary.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pr.push`        | `"ask"`           | How `task_pr` may push. Independent of `git.push`. Ask uses a real OpenCode session id, never a placeholder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pr.draft`       | `false`           | When `true`, create a draft. The caller can pass `ready` to open a ready-for-review request anyway.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `pr.closes`      | `false`           | Allow a `Closes` line in the default PR body.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

```jsonc
"git": { "push": "deny", "worktrees": "git" },
"pr": { "push": "ask", "draft": false }
```

## Budget, paths, thresholds, verify, close, context

| Option                 | Default              | Meaning                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budget.taskUsd`       | `0`                  | Soft per-task USD budget. `0` means off. `[impl]`, the rated implement aliases, and `[escalate]` refuse after the limit unless the description includes `budget-ok`.                                                                                                                                                        |
| `paths.home`           | detected             | The home repo.                                                                                                                                                                                                                                                                                                              |
| `paths.stateDir`       | `""` (auto)          | Working-state folder. Empty means `.chief`. A store in the old flat layout (`sessions/<key>.md`, top-level `tasks/`, `reports/`, `worktrees/`) or an old `state/` folder is not read. Task markdown written before task state moved into `chief.sqlite` is ignored (there is no importer); re-open the task or start fresh. |
| `paths.wiki`           | `"wiki"`             | Wiki directory.                                                                                                                                                                                                                                                                                                             |
| `paths.areas`          | `"areas"`            | Area files.                                                                                                                                                                                                                                                                                                                 |
| `paths.worktrees`      | `"worktrees"`        | Folder for task worktrees, relative to the home repo or absolute. `/chief-init` gitignores it and adds it to `watcher.ignore` when it is inside the home repo. `paths.repos` is no longer read: clones live where area files say.                                                                                                                                                                                                                                                                                           |
| `paths.worktree`       | `"{repo}/{task}"`    | New worktree path relative to `paths.worktrees`.                                                                                                                                                                                                                                                                               |
| `paths.branch`         | `"task/{task}"`      | Branch when `paths.branchTemplate` is empty.                                                                                                                                                                                                                                                                                |
| `paths.branchTemplate` | `""`                 | For example `"feat/{wi}-{task}"`.                                                                                                                                                                                                                                                                                           |
| `verify.timeoutMs`     | `120000`             | Per-command timeout for `task_verify`.                                                                                                                                                                                                                                                                                      |
| `close.retro`          | `true`               | `session_close` refuses until a `Retro:` line is recorded, by `retro` or `retroNone` on the call.                                                                                                                                                                                                                           |
| `context.replyLines`   | `10`                 | Reply cap in child prompts and context trimming.                                                                                                                                                                                                                                                                            |
| `context.mapMaxLines`  | `300`                | Line budget for `repo_map`.                                                                                                                                                                                                                                                                                                 |

## Sidebar and keys

| Option                                | Default                  | Meaning                                                                                           |
| ------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| `sidebar.enabled`                     | `true`                   | Session sidebar on `sidebar.content`.                                                             |
| `sidebar.footerStatus`                | `true`                   | Append the chief status strip to `home.footer.status`.                                            |
| `sidebar.sessionOnly`                 | `true`                   | Sidebar lists only tasks bound to the active chief session. Other sessions stay on the board.     |
| `sidebar.sections`                    | `[]`                     | Optional allowlist: `session`, `tasks`, `agents`, `trees`, `spend`, `attention`. Empty means all. |
| `keys.board`                          | `"ctrl+shift+b"`         | Open the kanban board.                                                                            |
| `keys.sidebarUp` / `keys.sidebarDown` | `"up,k"` / `"down,j"`    | Sidebar cursor.                                                                                   |
| `keys.sidebarOpen`                    | `"enter,return"`         | Open the task slice.                                                                              |
| `keys.sidebarBoard`                   | `"b"`                    | Open the board from the sidebar.                                                                  |
| `keys.sidebarJump`                    | `"g"`                    | Jump to the child session.                                                                        |
| `keys.sidebarRefresh`                 | `"r"`                    | Refresh the sidebar.                                                                              |
| `keys.boardLeft` / `keys.boardRight`  | `"left,h"` / `"right,l"` | Board columns.                                                                                    |
| `keys.boardUp` / `keys.boardDown`     | `"up,k"` / `"down,j"`    | Board cards.                                                                                      |
| `keys.boardOpen`                      | `"enter,return"`         | Open the task slice.                                                                              |
| `keys.boardInstall`                   | `"i"`                    | Run the install prompt.                                                                           |
| `keys.boardDismiss`                   | `"escape"`               | Dismiss the dialog.                                                                               |
| `keys.diff`                           | `"ctrl+shift+d"`         | Open the changes panel (global).                                                                  |
| `keys.diffUp` / `keys.diffDown`       | `"up,k"` / `"down,j"`    | Previous and next file in the changes panel.                                                      |
| `keys.diffScope`                      | `"d"`                    | Switch the changes panel between branch and working.                                              |
| `keys.diffRefresh`                    | `"r"`                    | Reload the changes panel.                                                                         |
| `keys.diffDone`                       | `"t"`                    | Show or hide done tasks in the changes panel.                                                     |
| `keys.diffClose`                      | `"q"`                    | Close the changes panel.                                                                          |

Set a bind to `"none"` or `""` to disable it. Sidebar binds apply only while the sidebar is focused. Board binds apply only in the kanban dialog.

## Routing alone

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-chief-of-staff",
      "options": {
        "features": {
          "sessions": false,
          "worktrees": false,
          "continuation": false,
        },
        "git": { "push": "allow" },
      },
    },
  ],
}
```

Labels then pick the model and nothing else is checked.

## Moved from flat keys

These flat keys are no longer read. Move each to its grouped path.

| Flat key                                                                                                                                 | Grouped                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `docs` / `worktrees` / `status` / `init` / `cloneMissing` / `narrate` / `continuation` / `continuationRetries` / `installDeps` | `features.<same>`                                                                                                |
| `delegate`                                                                                                                               | `agents.map`                                                                                                     |
| `allowAgents` / `discoverAgents` / `prCreator`                                                                                           | `agents.allow` / `agents.discover` / `agents.prCreator`                                                          |
| `maxStrongPerSession` / `liveCapture` / `strictActual` / `strictTiers`                                                                   | `models.*`                                                                                                       |
| `push` / `denyPush` / `askPush` / `statusBase` / `worktreeBackend` / `worktrunkCommand`                                                  | `git.push` (`denyPush` and `askPush` have no replacement) / `git.statusBase` / `git.worktrees` / `git.worktrunk` |
| `prPush` / `prDraft` / `prCloses`                                                                                                        | `pr.push` / `pr.draft` / `pr.closes`                                                                             |
| `taskBudgetUsd`                                                                                                                          | `budget.taskUsd`                                                                                                 |
| `wikiPath` / `areaRoot` / `worktreeRoot` / …                                                                                              | `paths.wiki` / `paths.areas` / `paths.worktrees` / …                                                                 |
| `sidebar` / `sidebarFooterStatus`                                                                                                        | `sidebar.enabled` / `sidebar.footerStatus`                                                                       |
| `keyBoard` / `keySidebarOpen`                                                                                                            | `keys.board` / `keys.sidebarOpen`                                                                                |

Earlier releases defaulted `models.strictTiers` and `models.strictActual` to `"off"`. To restore that soft behaviour, set both to `"off"`.
