# Agent notes

This repository is an OpenCode V2 plugin for the chief of staff pattern. One coordinating agent in a home repo delegates labelled work to sub-agents. The plugin puts the rules that matter in code, and a skipped step is refused with the next action.

Coding agents working on this plugin use this file. User setup and task flow live on the [docs site](https://kanzifucius.github.io/opencode-chief-of-staff/).

## Repo map

| Path | Role |
| --- | --- |
| `src/index.ts` | Server plugin. Registers agents, tools, slash commands, and hooks. |
| `src/tui.ts` | TUI plugin. Board, sidebar, footer strip, and keybinds. It reads the store. It does not route. |
| `src/routing/` | Profile routing. `router.ts` is the home-repo router. Labels, gates, models, and `/profile` live beside it. |
| `src/tools/` | Plugin tools. Session tools also live in `src/store/`. |
| `src/hooks/` | `before.ts`, `prompt.ts`, `idle.ts`, and `context.ts`. |
| `src/store/` | Task, session, worktree, and path helpers. `task-db.ts` owns the typed `tasks` and `worktrees` tables. Working files sit under `<home>/<stateDir>`. |
| `src/config/` | Grouped option schema and `resolveConfig`. Defaults live in `resolve.ts`. |
| `src/agents/` | Agent ids, the packaged-file reader, and worktree lockdown. |
| `agents/` | The five agent files as plain markdown. `/chief-init` copies them to `.opencode/agents/`. The plugin does not register agents at runtime. |
| `src/policy/` | Finish, review, continuation, session, and context policy. |
| `src/init/` | `/chief-init`: `command.ts` (no arguments) and `ensure.ts` (create, update, or leave each file). |
| `src/templates.ts` | Fills files under `templates/` with `renderTemplate`. |
| `templates/` | Prompt, tool, hand-off, and init markdown. |
| `scripts/render.mjs` | Writes `README.md` from `README.tmpl.md`. |
| `scripts/release.mjs` | Semver bump, README re-render, and release notes from merged PR titles. |
| `test/` | `node:test` suite. `harness.mjs` stubs `@opencode/plugin`. |
| `docs-site/` | MkDocs Material site. Pages are under `docs-site/docs`. |
| `examples/` | A sample `opencode.jsonc`. |

Profile routing is the only router. The old tier, `models.routing`, `models.tiers`, `features.chiefSelfImpl`, `features.tasks`, and `agents.map` `tier` options are not read and do not warn.

`paths.repos` and `features.areas` are no longer read and do not warn. Areas are always on. A clone lives only where its area file's `repos[].path` says (no folder scanning, `path` is required). Task worktrees go under `paths.worktrees` (default `worktrees`) as `paths.worktree` (default `{repo}/{task}`), resolved from the home repo. `/chief-init` edits `watcher.ignore` in the OpenCode config in place with `jsonc-parser`.

Working state defaults to `.chief/` (set `paths.stateDir` to change it). The old flat layout and the `state/` folder fallback are not supported. Each session lives in `sessions/<key>/` with `spec.md` (a readable view of the session: Problem, Solution, Decisions, Tickets and the generated checklist; no state is read back from it), and that session's `tasks/` (a readable view of each task) and `reports/`. `session_close` moves the folder to `archive/<key>/`. A task's folder follows from its row: `sessions/<session_key>`, or `archive/<session_key>` once that session is closed. Every task belongs to a session: `task_open` starts one from the task title when the calling chat has none (and refuses when there is no chat or session id), `upsertTask` refuses to create a row with no `session_key`, and `folderForDoc` refuses an unsafe key. A row from an older database with no session key keeps working but has no folder or view. Machine records and all task state live in `chief.sqlite`: the `tasks` table (status, review, findings, verify, worktree binding, `pr_url`, `session_key`, `blocked_by`, seams, Done when, AC and the rest, as typed columns) the `worktrees` table and the `sessions` table (`src/store/session-db.ts`: file key, slug, chat ids, status, grill mark, decisions, spec gate, ticket draft, retro, checklist ledger), beside profiles, events, runs, run-sessions, closures, history, and locks. `tasks/<id>.md` is a view regenerated from the row; its front matter is never parsed back, and text a person adds below it is kept. Writes go through `upsertTask` in `src/store/tasks.ts`, which uses an optimistic revision, not a file lock. Old task markdown, session front matter and loose JSON are not imported: a task or session with no row does not exist. Schema changes are additive (`CREATE TABLE IF NOT EXISTS`); the schema version is not bumped.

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
- Release is `workflow_dispatch`, or a `v*.*.*` tag push (the glob also matches `v0.8.0-rc.1`). It tests, bumps on dispatch, tags, and creates the GitHub Release. Bump kinds: `rc` (rc.N+1, or a new rc.1 from a stable version at the `level` input: `patch`, `minor` or `major`) and `release` (promote the rc). A release candidate (`x.y.z-rc.N`) is a GitHub prerelease and publishes to the npm `rc` dist-tag. Only one rc tag exists at a time: each release deletes older rc tags and prereleases. Notes cover everything since the last stable tag. npm publish stays off unless the workflow input enables it. See `docs-site/docs/reference/releasing.md`.

Run `npm run typecheck` before you open a pull request.

## Conventions

Edit the source, then render. `README.md` comes from `README.tmpl.md`. Hand edits to it fail `node scripts/render.mjs --check`. After a source change, run `npm run render` and commit the generated files.

A behaviour change needs matching pages under `docs-site/docs`. The docs job builds the site. It does not check that a page still matches the code.

Feature pull requests leave `package.json` at the current version. The release workflow bumps the version, re-renders the README, and commits `chore: release vX.Y.Z`.

Write commit subjects and pull request titles as `type(scope): subject`, matching recent history such as `feat(routing): make profile routing the only router`. Squash merges keep that title and append `(#N)`. Release notes bucket titles from those prefixes.

Use British English in docs, prompts, and user-facing copy, including behaviour, organisation, and recognise.

Config options are grouped only. A flat top-level key is ignored and warns once, naming its grouped path. The internal `Config` object stays flat.

Every placeholder under `templates/` must be listed in `TEMPLATE_VARS` in `src/templates.ts`. `renderTemplate` throws on a missing or unexpected placeholder.

The session checklist between `<!-- chief:tasks:begin -->` and `<!-- chief:tasks:end -->` is regenerated from task records. Edit Problem, Solution, Decisions, and other hand-written sections outside those markers.

## Gotchas

- `test/harness.mjs` replaces `@opencode/plugin` with `test/stub-sdk.mjs`. Tests do not start OpenCode or a model.
- A caller-supplied `model` on a delegation is dropped. Routing picks the model from the active profile.
- `task_pr` is registered on the worktree instance so a child in that worktree can open a pull request. Routing stays on the home instance.
- `scripts/render.mjs` does not write `docs-site/docs/index.md`. Check that page's version line yourself. The README version comes from `package.json`.
- Do not commit `node_modules` or `docs-site/site`.
- Flat top-level keys such as `grill`, `push`, or `wikiPath` are ignored. Put them under their group (`features`, `git`, `paths`). Tests may spell flat names through `grouped()` in `test/harness.mjs`.
