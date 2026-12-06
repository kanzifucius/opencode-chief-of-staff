# opencode-chief-of-staff

An [OpenCode](https://opencode.ai) V2 plugin for the chief of staff pattern: one coordinating agent in a home repo that delegates work in sub-repos to sub-agents.

The pattern usually lives in prompts, and prompts get skipped. This plugin moves the rules that matter into code. A delegation that skips a step is rejected with a message saying what to do next.

> Status: version 0.1.0, first release. Read [What was tested](#what-was-tested) before relying on it. It has not been run on GitHub Copilot models.

## What it does

| Part | Option | What code does |
| --- | --- | --- |
| Routing | always on | Every delegation starts with a label such as `[impl/normal]`. The label picks the model tier. A model passed by the caller is dropped. |
| Sizing | `sizing` | `task_size` counts the files a task needs. A heavy task must be gathered into a context file by a scout before it is implemented. |
| Complexity | `complexity` | `task_complexity` maps three factual answers to `low`, `normal` or `high`. An `[impl/*]` label that disagrees is corrected. |
| Briefs | `briefs` | An `[impl/*]` or `[review]` needs `state/briefs/<id>.md`. The child is told where the brief is, where to write its report, and how long its reply may be. |
| Worktrees | `worktrees` | `task_worktree` gives a task its own worktree of a sub-repo. Each `[impl/*]` and `[review]` child is moved into it before its first model request, so the sub-repo's `AGENTS.md` and skills are loaded. |
| Agents | `agents` | Registers `chief`, `scout`, `worker` and `reviewer` with their permission rules. |
| Push | `push` | `"deny"` (default) refuses `git push`; `"ask"` prompts you; `"allow"` lets it through. Legacy `denyPush` / `askPush` still map. |
| Task files | `tasks` | Writes `state/tasks/<id>.md` when a worktree, session or status changes. |
| Status | `status` | `task_status` refreshes each task from git (and its report) and prints a board. Groups by area when area files exist. |
| Init | `init` | `/chief-init` creates `state/`, `wiki/`, `.gitignore` entries, `AGENTS.md` pointers and an `areas/` template. Does not overwrite. |
| Areas | `areas` | Progressive disclosure: `AGENTS.md` lists areas; each `areas/<name>.md` holds repo pointer lines. Flat pointers in `AGENTS.md` / `repos.md` also work. `repo_index` reads them. |
| Clone if missing | `cloneMissing` | When on (default), `task_worktree` clones a missing repo from its recorded pointer URL only — never from an arbitrary caller URL. |
| Narration | `narrate` | Shows what the plugin is doing on the tool the agent called. Each plugin tool gets a live title. A subagent result starts with the route, the worktree move and, when it is known, where the child finished. |

Every part except routing can be switched off. See [Using routing alone](#using-routing-alone).

## Requirements

- OpenCode V2. Developed and run on 2.4.5. It does not work on V1, which has a different plugin API.
- `git` on the path.
- To run the tests: Node 22.18 or later.

## Install

The package is not on npm. Install it from git or from a local copy.

### From git

```bash
opencode plugin add github:kanzifucius/opencode-chief-of-staff
```

This installs the plugin and adds it to your global OpenCode configuration.

### From a local copy

```bash
git clone https://github.com/kanzifucius/opencode-chief-of-staff.git
```

Then list the directory in the `plugins` of the home repo's `opencode.jsonc`:

```jsonc
{
  "plugins": ["/path/to/opencode-chief-of-staff"]
}
```

A relative path such as `"./tools/opencode-chief-of-staff"` works too. To pass options, use the object form:

```jsonc
{
  "plugins": [{ "package": "/path/to/opencode-chief-of-staff", "options": { "push": "ask" } }]
}
```

### From npm (later)

Not published. When it is, the entry is the package name: `"plugins": ["opencode-chief-of-staff"]`.

## Set up the home repo

The plugin assumes this layout. `repos/` is in the home repo's `.gitignore`.

```
home/                      the home repo; start OpenCode here, with the chief agent
  opencode.jsonc
  state/                   written by the plugin and the agents; commit it
  wiki/                    long-lived notes; the chief may edit it
  repos/
    payments-api/          a clone of a sub-repo
    payments-api.wt/T-12/  a task's worktree, made by task_worktree
```

1. Run `/chief-init` once (or create the layout by hand). It adds `state/`, `wiki/`, `repos/` gitignore entries, short pointers in `AGENTS.md`, and an `areas/` template.
2. Fill in area pointer lines (name — what it is — local path — clone URL — optional hint), or for a small setup put those lines directly in `AGENTS.md` / `repos.md`.
3. Define the four model tiers. The defaults expect these aliases under the `github-copilot` provider; point each at a model you have. To use another provider, set the `tiers` option instead.

```jsonc
{
  "providers": {
    "github-copilot": {
      "models": {
        "tier-cheap":  { "modelID": "<small, fast model>",   "name": "Tier: cheap" },
        "tier-wide":   { "modelID": "<large-context model>", "name": "Tier: wide" },
        "tier-mid":    { "modelID": "<everyday coding model>", "name": "Tier: mid" },
        "tier-strong": { "modelID": "<strongest model>",     "name": "Tier: strong" }
      }
    }
  }
}
```

4. Clone each sub-repo under `repos/` (or let `task_worktree` clone from a pointer when `cloneMissing` is on).
5. Start OpenCode in the home repo and pick the `chief` agent.

### Areas (progressive disclosure)

Keep the home `AGENTS.md` to a short list of areas. Each area file holds the repo pointers for that slice of the organisation:

```md
## Areas
- billing — see `areas/billing.md`
```

```md
# Billing
- payments-api — Billing and invoices — repos/payments-api — https://github.com/acme/payments-api.git — read its AGENTS.md first
```

For a handful of repos, put the same pointer lines directly in `AGENTS.md` or `repos.md` instead of area files. The chief reads only the task's area; the scout reads that area file and each relevant repo's `AGENTS.md` before gathering.

`examples/opencode.jsonc` is a complete configuration.

## How a task flows

The chief does these in order. Code checks each one.

1. **Size.** `task_size` with the task id and the candidate files. The result says whether the task is light or heavy.
2. **Gather**, if heavy. A scout writes `state/context/<id>.md`.
3. **Rate.** `task_complexity` with the files expected to change and two facts: is the cause known, is a design choice open.
4. **Worktree.** `task_worktree` with the task id and the sub-repo.
5. **Brief.** The chief writes `state/briefs/<id>.md`. It must have a `Done when:` line.
6. **Implement.** `[impl/<level>] <id>` to the worker. The worker's session is moved into the worktree.
7. **Review.** `[review] <id>` to the reviewer: a fresh session, in the same worktree, read-only.
8. **Status.** `task_status` when you want a board; it updates `state/tasks/` from git and each report.
9. **Clean up.** `task_worktree_remove` once the branch is merged or dropped.

The first word after the label is the task id.

### Labels and tiers

| Label | Tier | Agent |
| --- | --- | --- |
| `[lookup]`, `[size]` | cheap | scout |
| `[gather]` | wide | scout |
| `[gather/deep]` | mid | scout |
| `[impl/low]` | cheap | worker |
| `[impl/normal]` | mid | worker |
| `[impl/high]` | strong | worker |
| `[review]` | strong | reviewer |
| `[escalate]` | strong | follow-up to an existing session |

### Tools

| Tool | What it does |
| --- | --- |
| `task_size` | Records files, repositories, bytes and approximate tokens for a task. More than `lightMaxTokens` is heavy. `deepMinRepos` or more repositories sends the gathering to the mid tier. |
| `task_complexity` | Records the rating. High: the cause is unknown, a design choice is open, or the change spans `highMinDirs` directories. Low: none of those and at most `lowMaxFiles` files. Otherwise normal. |
| `task_worktree` | Creates the worktree with `git worktree add`, or adopts an existing one, and records it. One task per worktree. Also writes `state/tasks/<id>.md`. With `areas` + `cloneMissing`, clones a missing repo from its pointer URL first. |
| `task_worktree_remove` | Removes a worktree it created. Refuses if there are uncommitted changes. Deletes the branch only if it is merged. |
| `task_status` | Refreshes each task from git (dirty/ahead/behind) and from its report's `status:` line. Writes `state/tasks/` and prints decisions first. Groups by area when area files exist. |
| `repo_index` | Lists areas, lists an area's repos, or resolves one repo by name (path, clone URL, hint). Does not clone. |

### Command

| Command | What it does |
| --- | --- |
| `/chief-init` | Creates the home-repo skeleton. Never overwrites a file that already exists. |

### Files

Everything is under `state/` in the home repo.

| Path | Written by |
| --- | --- |
| `state/size/<id>.json`, `state/complexity/<id>.json`, `state/worktrees/<id>.json` | the tools |
| `state/tasks/<id>.md` | the plugin: status, worktree, branch, session |
| `state/context/<id>.md` | the scout |
| `state/briefs/<id>.md` | the chief |
| `state/reports/<id>.md` | the worker |
| `state/routing.jsonl` | the plugin: one line per size, rating, worktree, status, init, delegation, rejection, child start and child finish |

## The session move

A sub-agent started from the home repo runs in the home repo, so it does not see the sub-repo's `AGENTS.md` or skills. This plugin moves it.

- When a task has a worktree, each new `[impl/*]` and `[review]` child is moved into it by the plugin, before the child's first model request. The child does not have to do anything.
- A delegation is rejected if the task's size or complexity record lists files under the sub-repo root and the task has no worktree. A task with no records is treated the same way. A task whose files are all in the home repo stays there.
- A child that is bound to a worktree and is somewhere else can call only `opencode_session_move`. Every other tool is refused until it is in its worktree.
- When a child finishes, the routing log records the directory it ran in. `mismatch: true` means it was not its worktree.
- `[gather]` children are not moved. They read across repos and write the context file in the home repo.
- In the home repo, the built-in `opencode_worktree_create` tool is refused: from there it makes a worktree of the home repo, not of a sub-repo.

If the sub-repo root is outside the home repo (a sibling layout), set `subRepoRoot` to its path and install the plugin globally. OpenCode finds configuration by walking up from the session's directory, so a plugin or agent defined only in the home repo is not found from a sibling directory. This layout has not been run.

## Options

Defaults are in `src/config.ts`.

| Option | Default | Meaning |
| --- | --- | --- |
| `sizing`, `complexity`, `briefs`, `worktrees`, `agents`, `tasks`, `status`, `init`, `areas`, `cloneMissing`, `narrate` | `true` | Switch a part off with `false`. |
| `push` | `"deny"` | `"deny"` refuses `git push`; `"ask"` uses `permission.assert`; `"allow"` lets it through. Legacy `denyPush` / `askPush` still work. |
| `areaRoot` | `"areas"` | Directory of area files relative to the home repo. |
| `tiers` | four `github-copilot/tier-*` lists | Ordered model preferences per tier (`cheap`, `wide`, `mid`, `strong`). The first one in the live model list wins. `provider/model#variant` selects a variant. |
| `maxStrongPerSession` | `3` | Strong-tier delegations allowed per chief session. |
| `lightMaxTokens` | `30000` | Above this a task is heavy. Tokens are bytes divided by four. |
| `deepMinRepos` | `3` | Repositories from which gathering runs on the mid tier. |
| `lowNeedsSize` | `true` | `false` lets a task rated low skip the size record. |
| `highMinDirs` | `3` | Directories from which a change is rated high. |
| `lowMaxFiles` | `2` | Files up to which a change is rated low. |
| `subRepoRoot` | `"repos"` | Where the clones and worktrees live, relative to the home repo, or absolute. |
| `worktreePath` | `"{repo}.wt/{task}"` | Where a new worktree goes, relative to `subRepoRoot`. |
| `branch` | `"task/{task}"` | Branch made for a new worktree. |
| `home` | detected | The home repo. Detected as the directory above `subRepoRoot` that holds the OpenCode configuration. |
| `replyLines` | `10` | The reply cap written into each child's prompt. |
| `statusBase` | `"main"` | Branch each worktree is compared to by `task_status`. |

### Using routing alone

```jsonc
{
  "plugins": [{
    "package": "/path/to/opencode-chief-of-staff",
    "options": { "sizing": false, "complexity": false, "briefs": false, "worktrees": false, "agents": false, "tasks": false, "status": false, "init": false, "areas": false, "cloneMissing": false, "narrate": false, "push": "allow" }
  }]
}
```

Labels then pick the model and nothing else is checked. Add parts back one at a time.

### Your own agents

An agent file with the same name as a registered agent is applied on top of it: the file's description, mode and prompt replace the plugin's; its permission rules are appended after the plugin's (they do not remove them). To use files only, set `agents: false` and copy `examples/agents/*.md` into `.opencode/agents/`. Those files are generated from the same source as the registered agents.

## Limits

- The plugin trusts the facts it is given. A chief that lists the wrong files gets the wrong size.
- The reply cap is an instruction. Nothing trims a long reply.
- The push guard matches the command text. It stops an agent pushing by habit; it is not a security boundary. Use branch protection for that.
- `task_worktree` may clone from a recorded pointer (`cloneMissing`), but it does not install dependencies. A new worktree starts from the clone's current `HEAD` unless you pass `base`.
- Clone URLs come only from pointer files. The tool never takes a URL from the caller.
- One task changes one repository. A change across two repos is two tasks.

## What was tested

Ran on OpenCode 2.4.5:

- Stub-host tests for every part that ships (`npm test`): routing, sizing, the complexity rubric, briefs, worktrees, the session move, the tool gate for a bound child, push deny/ask/allow, task files, `task_status`, `/chief-init`, `repo_index`, clone-if-missing from a pointer, area grouping on the status board, agent registration, narration on the tool row and the subagent result, and each part switched off.
- Type-check against `@opencode/plugin` 2.4.5.
- Local directory install (`plugins: ["/path/to/opencode-chief-of-staff"]`) and `opencode plugin add` from a git URL (verified with a local git remote; the public GitHub URL is the same shape).
- On free hosted stand-in models (not Copilot): four end-to-end chief flows (two small, two large) with size → rate → worktree → brief → implement; both large tasks gathered; every child moved into its nested worktree with `mismatch: false`; brief gate and push refusal seen under OpenCode; three-repo heavy → `[gather/deep]` with label correction; "Already recorded"; out-of-record complexity rejected.
- On a local stand-in model: agent permission rules; plugin-driven session move with sub-repo skill load; push refusal.
- Live OpenCode 2.4.5 with the plugin path and no `.opencode/agents` files: `opencode debug agents` listed `chief`, `scout`, `worker` and `reviewer` with the plugin modes and permission rules; `opencode run --agent chief` completed a reply. A same-name `.opencode/agents/chief.md` replaced the chief's description and prompt and appended its permission rules; a subsequent `run --agent chief` used the file prompt.
- Live OpenCode 2.4.5 for `repo_index` and clone-if-missing against a local bare remote (see the latest package history).

Not run:

- GitHub Copilot models.
- A `[review]` after a task that stayed rated high through to delegation.
- Sibling-layout worktrees.
- Publishing to npm.
- `push: "ask"` under a live OpenCode TUI (stub-host only so far).
- End-to-end hosted rerun of `task_status` / `/chief-init` / areas (stub-host covered; live check covered `repo_index` and clone-if-missing only).
- `agents: false` with only example agent files (files-only install path).

## Planned, not built

- Refusing to close a task rated high without a review.
- Dependency install after a worktree is created.
- Publishing to npm.

## Development

```bash
npm install
npm test           # stub-host tests: no OpenCode server, no model
npm run typecheck
npm run render     # regenerates README.md and examples/agents from the source
```

The package name and repository are set in `package.json` only.

## Licence

MIT. See [LICENSE](LICENSE).
