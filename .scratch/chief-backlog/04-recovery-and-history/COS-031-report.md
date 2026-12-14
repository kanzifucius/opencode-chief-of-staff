# COS-031 report — Task history command

Status: Complete

Suggested commit subject: `feat(commands): add /chief-history for task attempts`

## Files changed

COS-030 and the other uncommitted work were left in place. This ticket changes:

- `src/tools/history.ts` — read-only history: attempts, event assignment, run labels, and `limit` / `kind` / `attempt` / `since`
- `src/plugin/commands.ts` — registers `/chief-history` beside `/chief-check` when `features.init` is on
- `test/chief-history.test.mjs` — active, archived, reused-id, same-generation, filter, limit and read-only fixtures
- `test/chief-close.test.mjs`, `test/chief-init-setup.test.mjs`, `test/pattern.test.mjs` — command lists include `chief-history`
- `docs-site/docs/reference/commands.md` — command behaviour
- `docs-site/docs/reference/tools.md` — task-history section points at the command
- `docs-site/docs/reference/configuration.md` — workflow-history section points at the command (this page also holds the COS-030 retention text)
- `docs-site/docs/guides/architecture.md` — command diagram and the events row
- `.scratch/chief-backlog/04-recovery-and-history/COS-031-task-history-command.md` — criteria ticked, status Complete
- `.scratch/chief-backlog/PROGRESS.md` — COS-031 ticked

`src/index.ts` already loads `registerCommands`. No prompt or README source changed, so nothing was regenerated. `package.json` was not changed.

## How each acceptance criterion is met

### Add /chief-history for active and archived tasks

The command is registered in the same init-gated block as `/chief-check`. With a task id it loads the active markdown file and every `<stateDir>/history/*.json` record for that id. Either source is enough. If both are missing, the reply names the id and does not invent a history. The slash command posts that text through the same session reply path as `/chief-check`, including `delivery`, and a thrown read is reported as `History failed: …`. The fixture that runs the command snapshots the home directory before and after and requires the files to be unchanged.

An archived-only task prints one archived attempt. An active-only task prints one active attempt. A task that was closed and opened again under the same id prints both.

### Distinguish attempts chronologically

Attempts are ordered by archive `closedAt`, oldest first. The active file is the last attempt when `taskGeneration` shows it is a new file. When the active file's generation key is the archive key, the reply keeps a single attempt and says the archive was already recorded.

Workflow events for the task are placed in that order. The archive event is appended after `closedAt` is stored, so a close line slightly later than `closedAt`, and earlier than the next archive, stays on the attempt it closed. Inside an attempt, lines stay in timestamp order. The first time a run id appears, the reply labels that run (label, agent and `routedAt` when the run record is still there).

The representative fixture closes `billing-fix` as abandoned, then as completed, then leaves a running file. The abandoned close line stays in attempt 1, the completed close line stays in attempt 2, and the March events stay in attempt 3. An event for another task is omitted.

### Filter or limit long histories

The default keeps the latest 20 events. Attempt sections whose events all fall outside that window are omitted, and a history of more than 20 attempt sections keeps the latest 20. The summary states how many events are shown and how many earlier attempts were omitted.

- `limit <number>` or `limit all` changes the cap. `all` shows every attempt and event.
- `kind lifecycle`, `kind routing` or `kind review` keeps events of that kind. Attempts with none are hidden.
- `attempt <number>` selects one attempt, counting from the oldest. A number past the end is refused and does not print a partial history.
- `since <date-or-time>` drops earlier events and attempts. A date such as `2026-02-01` is midnight UTC.

Unknown options, a repeated key, a bad limit, kind or date, and a task id that fails `isTaskId` return the usage line. Flags may be written as `limit` or `--limit`.

## Commands and results

- `node --test test/chief-history.test.mjs` — 7 passed
- `npm test` — 574 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale, so `npm run render` was not run
- `python3 -m mkdocs build --strict` from `docs-site` — passed

After the full suite, the history test file only merged its imports. `node --test test/chief-history.test.mjs` was run again and passed. No commit and no push.

## Concerns

A close line stays on its archive when it is the next event after `closedAt` and before the next archive. A workflow event timestamped between the stored `closedAt` and that close line would place the close line on the following attempt. `archiveTask` appends the close event immediately, which is the case the fixture covers.

Events whose task has neither an active file nor a terminal archive are not listed. The reply says there is no active or archived task.

`/chief history` is not a dispatcher alias. The command is `/chief-history`, matching `/chief-check`.
