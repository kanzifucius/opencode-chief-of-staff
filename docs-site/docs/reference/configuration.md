---
title: "Configuration"
description: "Grouped plugin options, defaults, and short examples."
keywords: ["config", "options", "features", "models", "paths"]
---

Defaults live in `src/config/resolve.ts`. Prefer the grouped public shape. Flat keys still work for one release and emit one deprecation warning each at startup. When both flat and grouped set the same field, the grouped value wins. The internal config object stays flat.

### Workflow history

Set `features.historyDays` to a positive whole number to remove workflow events older than that many days on the next append. The default (`0`) keeps events indefinitely. Expiry leaves run records and terminal task archives intact.

Each event in `<stateDir>/chief.sqlite` records a UTC timestamp, actor (chief or session), task, run ID when applicable, action and reasons. Events cover lifecycle changes, routing choices and review outcomes. Concurrent writers insert by event id and ignore duplicates. State and event writes are separate, so an interruption between them can leave a gap. A later retry of the same route, start, or submit republishes a missing event without adding a second one. Task field changes are not backfilled once the task file already matches. Task and run records remain authoritative. `/chief-history <task-id>` reads the events and terminal archives for one active or archived task. `/chief-explain <task-id>` reads the task record, the review rules, and the profile routing facts, including the latest routing event when one exists. `/chief-resume` reads the events, the terminal archives, and the session briefs, then recommends continuation. It calls `reconcileProject` and does not write state. `/chief-recover` applies the `reconcileProject` remedies and summarises each write or each record it left in place. See [Commands](commands.md).

New flags accept the grouped name only. A top-level `grill`, `frontier`, `spec`, `closeRetro`, `profile`, `profileOrder`, `profiles`, or `historyDays` key is ignored. A saved `models.routing`, `models.tiers`, `features.chiefSelfImpl`, or `agents.map` `tier` warns once and is ignored.

Names that are both a group and a legacy flat flag (`sizing`, `complexity`, `agents`, `sidebar`): a non-object value is the flat flag; an object is the nested group.

## Features

| Option | Default | Meaning |
| --- | --- | --- |
| `features.sizing`, `features.complexity`, `features.briefs`, `features.worktrees`, `features.tasks`, `features.status`, `features.init`, `features.areas`, `features.cloneMissing`, `features.narrate`, `features.continuation` | `true` | Switch a part off with `false`. |
| `features.registerAgents` | `true` | Register the built-in agents. |
| `features.continuationRetries` | `2` | Idle steers before `needs-decision`. `0` marks on the first idle. |
| `features.historyDays` | `0` | Days to keep workflow events. `0` keeps them. A positive whole number removes older events on the next append. Run records and terminal archives stay. |
| `features.installDeps` | `false` | After `task_worktree`, install dependencies. A failed install refuses implement and review until you call `task_worktree` again. |
| `features.grill` | `true` | Chief-session `task_open` refuses until the grill is confirmed or skipped. Needs `features.briefs`. A one-line skip is enough for a single known fix. |
| `features.spec` | `true` | Register `spec_write`, `ticket_draft`, and `ticket_approve`. A second `task_open` needs a spec seam and an approved ticket draft. The first task does not. |
| `features.seams` | `true` | High close needs a `Red:` line. Implement does not wait for seams. |
| `features.reviewAxes` | `true` | Refuse `[review]`. Send `[review/standards]` and `[review/spec]`. |
| `features.prototype` | `true` | Open design choice refuses implement until `task_prototype`. Settling the choice and calling `task_complexity` with `design_choice: false` clears the gate. |
| `features.frontier` | `true` | Implement and review wait until every `blockedBy` task is done or archived as completed. |
| `features.bugLoop` | `true` | A `kind: bug` task refuses implement until Done when has failed once. A task that is not a bug proceeds. |

Those workflow flags are on when the key is omitted. An explicit `false` wins.

```jsonc
"features": {
  "grill": false,
  "spec": false,
  "seams": false,
  "reviewAxes": false,
  "prototype": false,
  "frontier": false,
  "bugLoop": false
},
"close": { "retro": false }
```

## Default path

The default session uses this path. `/chief-init` does not write these flags. Omitting them leaves them on.

1. `brief_ensure`, then grill. Confirm with `brief_grill`, or skip with a one-line reason for a single known fix.
2. First `task_open`. A second task needs `spec_write` with a Testing decisions seam, then `ticket_draft` and `ticket_approve`.
3. Size, optional map, gather if heavy.
4. If a design choice is still open, settle it or call `task_prototype`.
5. Worktree. A `kind: bug` task must fail Done when once before implement.
6. Implement a ready task. An unsatisfied dependency waits. Implement does not wait for seams.
7. `[review/standards]` and `[review/spec]`, then `task_findings`.
8. `task_verify`, then `task_pr`.
9. `task_close`. High close needs a `Red:` line.
10. `brief_retro` with one proposal, or with `none` and a reason, then `brief_close`. Close copies settled decisions and `## Terms` into the wiki.

Turn one step off with the matching key set to `false`: `features.grill`, `features.spec`, `features.seams`, `features.reviewAxes`, `features.prototype`, `features.frontier`, `features.bugLoop`, or `close.retro`.

## Models

| Option | Default | Meaning |
| --- | --- | --- |
| `models.profile` | `"balanced"` | Starting profile. `/profile` can override it for one session. A session with no override uses this name. |
| `models.profileOrder` | `economy`, `balanced`, `careful` | Order used after a failed verify. |
| `models.profiles` | built-in `economy`, `balanced`, `careful` | Map of profile name to required `chief`, `scout`, `worker`, and `reviewer`, plus optional `prCreator`. An omitted `prCreator` uses that profile's worker model. Omitted profiles use the built-in alias set. An explicit incomplete map refuses setup. |
| `models.maxStrongPerSession` | `0` | Count of `[impl]` and `[escalate]` delegations per chief session while the task is on the last name in `models.profileOrder`. `0` means unlimited. |
| `models.liveCapture` | `true` | Record the model from the resolve and request hooks. |
| `models.strictActual` | `"refuse"` | Mismatch marks `needs-decision` and blocks further routed work. `"flag"` marks only. `"off"` records only. |
| `models.strictTiers` | `"refuse"` | Startup abort when a required profile model is missing and the live list is ready. `"off"` warns only. |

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
| --- | --- | --- |
| `permissions` | omitted | Written by `/chief-init` when you accept a proposal. `source` must be `detected`, `strict`, or `kept`. `commands` stores the standing tool list, and `roles` stores the rules. When a role list is present, registered agents use that list. A missing block, or any other `source`, keeps the built-in rules. See [role-permission confirmation](../guides/role-permissions.md). |

## Agents

Prefer grouped keys. Flat aliases still work for one release.

| Option | Flat alias | Default | Schema |
| --- | --- | --- | --- |
| `agents.map` | `delegate` | `{}` | Object. Keys are class labels matching `[a-z][a-z0-9/-]*`, with or without brackets (`[azdo]` or `azdo`). A string value is the agent id (`[a-z][\w-]*`). An object value is `{ "agent": string, "work"?: boolean, "model"?: string }`. Custom labels default `work` to false. `impl` and `review` keys default `work` to true unless `work` is false. A non-empty `model` pins that model and fails closed if it is missing. A map with no pin uses the profile role model when the label has a role, or the agent model for a custom label. Default `[pr]` maps to `pr-creator` when `agents.prCreator` is on. |
| `agents.allow` | `allowAgents` | `[]` | Array of agent id strings. Those ids may run under `[agent/<name>]`. |
| `agents.discover` | `discoverAgents` | `true` | Boolean. When true, eligible user agents (`mode` `subagent` or `all`, not hidden, not built-in) join the pass-through allowlist and the chief label table. |
| `agents.prCreator` | `prCreator` | `true` | Register `pr-creator` and the default `[pr]` map. |

`azdo` in the examples is an agent defined in OpenCode, outside this plugin. The map only routes to that existing id. A mapped label such as `[azdo]` is accepted once that key is in `agents.map`. Without a map entry, an unknown label is refused. The error names `allowAgents`, `discoverAgents`, and `delegate`.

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

The same settings with the flat aliases:

```jsonc
"delegate": { "[azdo]": "azdo" },
"allowAgents": ["docs"],
"discoverAgents": true
```

An agent file with the same name as a registered agent is applied on top of it. To use files only, set `features.registerAgents` to false and copy `examples/agents/*.md` into `.opencode/agents/`.

## Git and pull requests

| Option | Default | Meaning |
| --- | --- | --- |
| `git.push` | `"deny"` | `"deny"` refuses `git push` from agent shells. `"ask"` prompts. `"allow"` lets it through. Does not control `task_pr`. |
| `git.statusBase` | `"main"` | Branch name used as `origin/<statusBase>` when creating a worktree, and as the fallback `task_status` compares with when the task has no stored base. |
| `git.worktrees` | `"git"` | `"git"` or `"worktrunk"`. Worktrunk needs `wt` on `PATH`, or `git.worktrunk`. It does not fall back to git. When set to `"worktrunk"`, `task_worktree` writes a `post-start` `wt step copy-ignored` hook into each clone's `.config/wt.toml` (idempotent) and runs that step after creating a worktree, so gitignored files such as `.env` are copied even though agent switches use `--no-hooks`. |
| `git.worktrunk` | `""` (means `wt`) | Path or command for the Worktrunk binary. |
| `pr.push` | `"ask"` | How `task_pr` may push. Independent of `git.push`. Ask uses a real OpenCode session id, never a placeholder. |
| `pr.draft` | `false` | When `true`, create a draft. The caller can pass `ready` to open a ready-for-review request anyway. |
| `pr.closes` | `false` | Allow a `Closes` line in the default PR body. |

```jsonc
"git": { "push": "deny", "worktrees": "git" },
"pr": { "push": "ask", "draft": false }
```

## Budget, paths, thresholds, verify, close, context

| Option | Default | Meaning |
| --- | --- | --- |
| `budget.taskUsd` | `0` | Soft per-task USD budget. `0` means off. `[impl]`, the rated implement aliases, and `[escalate]` refuse after the limit unless the description includes `budget-ok`. |
| `paths.home` | detected | The home repo. |
| `paths.stateDir` | `""` (auto) | Working-state folder. Empty keeps `state/` if it exists, otherwise `.chief`. |
| `paths.wiki` | `"wiki"` | Wiki directory. |
| `paths.areas` | `"areas"` | Area files. |
| `paths.repos` | `"repos"` | Clone folders. A list is allowed. |
| `paths.worktree` | `"{repo}.wt/{task}"` | New worktree path relative to the clone root. |
| `paths.branch` | `"task/{task}"` | Branch when `paths.branchTemplate` is empty. |
| `paths.branchTemplate` | `""` | For example `"feat/{wi}-{task}"`. |
| `sizing.lightMaxTokens` | `30000` | Above this a task is heavy. |
| `sizing.deepMinRepos` | `3` | Repo count that sends gather to `[gather/deep]`. In profile routing that label still uses the scout model. |
| `sizing.lowNeedsSize` | `true` | `false` lets a low-rated task skip the size record. |
| `complexity.highMinDirs` | `3` | Directories from which a change is rated high. |
| `complexity.lowMaxFiles` | `2` | Files up to which a change is rated low. |
| `verify.timeoutMs` | `120000` | Per-command timeout for `task_verify`. |
| `close.wikiLine` | `true` | Fold Done when and a short outcome into `closed-tasks.md`. |
| `close.retro` | `true` | `brief_close` refuses until `brief_retro` writes a `Retro:` line. `none` with a reason is enough. |
| `context.replyLines` | `10` | Reply cap in child prompts and context trimming. |
| `context.mapMaxLines` | `300` | Line budget for `repo_map`. |

## Sidebar and keys

| Option | Default | Meaning |
| --- | --- | --- |
| `sidebar.enabled` | `true` | Session sidebar on `sidebar.content`. |
| `sidebar.footerStatus` | `true` | Append the chief status strip to `home.footer.status`. |
| `sidebar.sessionOnly` | `true` | Sidebar lists only tasks bound to the active chief session brief. Other sessions stay on the board. |
| `sidebar.sections` | `[]` | Optional allowlist: `brief`, `tasks`, `agents`, `trees`, `spend`, `attention`. Empty means all. |
| `keys.board` | `"ctrl+shift+b"` | Open the kanban board. |
| `keys.sidebarUp` / `keys.sidebarDown` | `"up,k"` / `"down,j"` | Sidebar cursor. |
| `keys.sidebarOpen` | `"enter,return"` | Open the task slice. |
| `keys.sidebarBoard` | `"b"` | Open the board from the sidebar. |
| `keys.sidebarJump` | `"g"` | Jump to the child session. |
| `keys.sidebarRefresh` | `"r"` | Refresh the sidebar. |
| `keys.boardLeft` / `keys.boardRight` | `"left,h"` / `"right,l"` | Board columns. |
| `keys.boardUp` / `keys.boardDown` | `"up,k"` / `"down,j"` | Board cards. |
| `keys.boardOpen` | `"enter,return"` | Open the task slice. |
| `keys.boardInstall` | `"i"` | Run the install prompt. |
| `keys.boardDismiss` | `"escape"` | Dismiss the dialog. |

Set a bind to `"none"` or `""` to disable it. Sidebar binds apply only while the sidebar is focused. Board binds apply only in the kanban dialog.

## Routing alone

```jsonc
{
  "plugins": [{
    "package": "/path/to/opencode-chief-of-staff",
    "options": {
      "features": {
        "sizing": false,
        "complexity": false,
        "briefs": false,
        "worktrees": false,
        "registerAgents": false,
        "tasks": false,
        "status": false,
        "init": false,
        "areas": false,
        "cloneMissing": false,
        "narrate": false,
        "continuation": false
      },
      "git": { "push": "allow" }
    }
  }]
}
```

Labels then pick the model and nothing else is checked.

## Flat to grouped

| Flat (legacy) | Grouped |
| --- | --- |
| `agents` (bool) | `features.registerAgents` |
| `sizing` / `complexity` / `briefs` / … | `features.<same>` |
| `delegate` | `agents.map` |
| `allowAgents` / `discoverAgents` / `prCreator` | `agents.allow` / `agents.discover` / `agents.prCreator` |
| `maxStrongPerSession` / `liveCapture` / `strictActual` / `strictTiers` | `models.*` |
| `push` / `statusBase` / `worktreeBackend` / `worktrunkCommand` | `git.push` / `git.statusBase` / `git.worktrees` / `git.worktrunk` |
| `prPush` / `prDraft` / `prCloses` | `pr.push` / `pr.draft` / `pr.closes` |
| `taskBudgetUsd` | `budget.taskUsd` |
| `wikiPath` / `areaRoot` / `subRepoRoot` / … | `paths.wiki` / `paths.areas` / `paths.repos` / … |
| `closeWikiLine` | `close.wikiLine` |
| `sidebar` / `sidebarFooterStatus` | `sidebar.enabled` / `sidebar.footerStatus` |
| `keyBoard` / `keySidebarOpen` | `keys.board` / `keys.sidebarOpen` |

Earlier releases defaulted `models.strictTiers` and `models.strictActual` to `"off"`. To restore that soft behaviour, set both to `"off"`.
