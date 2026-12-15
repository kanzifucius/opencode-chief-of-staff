# Agent notes

This repository is an OpenCode V2 plugin for the chief of staff pattern. One coordinating agent in a home repo delegates labelled work to sub-agents. The plugin puts the rules that matter in code, and a skipped step is refused with the next action.

Coding agents working on this plugin use this file. User setup and task flow live on the [docs site](https://kanzifucius.github.io/opencode-chief-of-staff/).

## Repo map

| Path | Role |
| --- | --- |
| `src/index.ts` | Server plugin. Registers agents, tools, slash commands, and hooks. |
| `src/tui.ts` | TUI plugin. Board, sidebar, footer strip, and keybinds. It reads the store. It does not route. |
| `src/routing/` | Profile routing. `router.ts` is the home-repo router. Labels, gates, models, and `/profile` live beside it. |
| `src/tools/` | Plugin tools. Brief and session tools also live in `src/store/`. |
| `src/hooks/` | `before.ts`, `prompt.ts`, `idle.ts`, and `context.ts`. |
| `src/store/` | Task, session, worktree, and path helpers. Working files sit under `<home>/<stateDir>`. |
| `src/config/` | Grouped option schema and `resolveConfig`. Defaults live in `resolve.ts`. |
| `src/agents/` | Agent ids, the packaged-file reader, and worktree lockdown. |
| `agents/` | The five agent files as plain markdown. `/chief-init` copies them to `.opencode/agents/`. The plugin does not register agents at runtime. |
| `src/policy/` | Finish, review, continuation, brief, and context policy. |
| `src/init/` | `/chief-init`: `command.ts` (no arguments) and `ensure.ts` (create, update, or leave each file). |
| `src/templates.ts` | Fills files under `templates/` with `renderTemplate`. |
| `templates/` | Prompt, tool, hand-off, and init markdown. |
| `scripts/render.mjs` | Writes `README.md` from `README.tmpl.md`. |
| `scripts/release.mjs` | Semver bump, README re-render, and release notes from merged PR titles. |
| `test/` | `node:test` suite. `harness.mjs` stubs `@opencode/plugin`. |
| `docs-site/` | MkDocs Material site. Pages are under `docs-site/docs`. |
| `examples/` | A sample `opencode.jsonc`. |

Profile routing is the only router. A saved `models.routing`, `models.tiers`, `features.chiefSelfImpl`, or `agents.map` `tier` warns once and is ignored.

Working state defaults to `.chief/`. When `paths.stateDir` is unset and a legacy `state/` folder already exists, that folder is kept. There is no rename migration. Each session brief lives in `sessions/<key>/` with `brief.md`, `spec.md`, and that brief's `tasks/`, `reports/`, `worktrees/`, and legacy `briefs/`. Tasks with no brief sit in `sessions/_unbound/`. `brief_close` moves the folder to `archive/<key>/`. `index/<id>` names the folder for one task. A store still on the flat layout (`sessions/<key>.md`, or top-level `tasks/`, `reports/`, `worktrees/`, or `briefs/`) refuses task tools until `state_migrate` or `/chief-init` moves it. Machine records (profiles, events, runs, run-sessions, closures, history, and locks) live in `chief.sqlite`. Readable legacy JSON under those folder names is imported on open and removed.

A session moved into a sub-repo worktree gets a second plugin instance. Both instances register guards and tools. The instance whose directory is the home repo routes `subagent` calls and runs the chief write gate.

There is no compile step. The package entry is `src/index.ts`. Tests need Node 22.18 or later because they import that TypeScript source.

## Commands

```bash
npm ci
npm test
npm run typecheck
npm run render
node scripts/render.mjs --check
```

`npm test` runs `node --test test/*.test.mjs`. `npm run typecheck` runs `tsc -p .`. `npm run render` writes generated files. `--check` fails when any generated file is stale.

Preview the docs locally with `cd docs-site && python3 -m pip install -r requirements.txt && python3 -m mkdocs serve`. Strict build is `python3 -m mkdocs build --strict` from `docs-site`.

## CI

CI runs on pull requests and on pushes to `main`.

- Test job, Node 22.18: `npm ci`, `npm run typecheck`, `npm test`, then `node scripts/render.mjs --check`.
- Docs job, only when `docs-site/**` or `.github/workflows/docs.yml` changes: MkDocs Material, then `python -m mkdocs build --strict`. A push to `main` deploys GitHub Pages.
- Release is `workflow_dispatch`, or a `v*.*.*` tag push. It tests, bumps on dispatch, tags, and creates the GitHub Release. npm publish stays off unless the workflow input enables it.

Run `npm run typecheck` before you open a pull request.

## Conventions

Edit the source, then render. `README.md` comes from `README.tmpl.md`. Hand edits to it fail `node scripts/render.mjs --check`. After a source change, run `npm run render` and commit the generated files.

A behaviour change needs matching pages under `docs-site/docs`. The docs job builds the site. It does not check that a page still matches the code.

Feature pull requests leave `package.json` at the current version. The release workflow bumps the version, re-renders the README, and commits `chore: release vX.Y.Z`.

Write commit subjects and pull request titles as `type(scope): subject`, matching recent history such as `feat(routing): make profile routing the only router`. Squash merges keep that title and append `(#N)`. Release notes bucket titles from those prefixes.

Use British English in docs, prompts, and user-facing copy, including behaviour, organisation, and recognise.

Prefer grouped config keys. Flat aliases still resolve and emit one deprecation warning each. Grouped values win when both are set. The README says the flat aliases last for one release.

Every placeholder under `templates/` must be listed in `TEMPLATE_VARS` in `src/templates.ts`. `renderTemplate` throws on a missing or unexpected placeholder.

The session checklist between `<!-- chief:tasks:begin -->` and `<!-- chief:tasks:end -->` is regenerated from task records. Edit Goal, Scope, Decisions, and other hand-written sections outside those markers.

## Gotchas

- `test/harness.mjs` replaces `@opencode/plugin` with `test/stub-sdk.mjs`. Tests do not start OpenCode or a model.
- A caller-supplied `model` on a delegation is dropped. Routing picks the model from the active profile.
- `task_pr` is registered on the worktree instance so a child in that worktree can open a pull request. Routing stays on the home instance.
- Leftover tier keys still exist in internal resolve code for ignore-and-warn. Do not restore them as a public router.
- `scripts/render.mjs` does not write `docs-site/docs/index.md`. Check that page's version line yourself. The README version comes from `package.json`.
- Do not commit `node_modules` or `docs-site/site`.
- Grouped flags such as `grill`, `frontier`, and `spec` are ignored at the top level. Put them under `features`.
