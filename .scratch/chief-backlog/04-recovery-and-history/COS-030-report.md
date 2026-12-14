# COS-030 report — Workflow history

Status: Complete

Suggested commit subject: `feat(store): publish immutable workflow events`

## Files changed

- `src/store/events.ts` — new immutable event log: append, read, duplicate detection, staging, retention
- `src/store/runs.ts` — routing, start, submit and finish events, republished on retry
- `src/store/tasks.ts` — lifecycle and review field diffs beside task writes
- `src/store/history.ts` — terminal archive events, including a repeat close
- `src/store/paths.ts` — `openStore` carries `historyDays`
- `src/config/schema.ts` — grouped `features.historyDays`
- `src/config/resolve.ts` — default `0`, positive whole numbers only, top-level key ignored
- `src/plugin/services.ts` — server store receives the resolved retention
- `src/hooks/prompt.ts` — start events name the child session, run and label
- `src/application/complete-run.ts` — completion reasons on the task write
- `src/application/delegate.ts` — routing note is stored on the route event
- `test/workflow-history.test.mjs` — concurrency, retries, immutability, retention and config fixtures
- `docs-site/docs/reference/configuration.md` — retention, event shape, grouped-only key
- `docs-site/docs/reference/tools.md` — events beside run records
- `docs-site/docs/guides/architecture.md` — `events/` in the state table

## How each acceptance criterion is met

### Append timestamped event ID, actor, task, run and reasons for lifecycle, routing and review

`appendEvent` writes one JSON file per event under `<stateDir>/events/<eventId>.json`. Each record has `eventId`, a UTC `timestamp`, `actor`, `task`, `runId` when the change belongs to a run, `action`, `reasons` and `kind` (`lifecycle`, `routing` or `review`).

- Routing is published from `routeRun`, including the label, agent, requested model and any route note.
- Lifecycle covers task status and related fields, run start, submit, non-review finish, and terminal archive.
- Review covers review fields on the task and a finished `review` or `review/*` run.
- Prompt binding and run completion pass the child session, run id and the reason for the change.

The fixture `task, route, review and closure survive retries with reasons and identities` requires all three kinds, a run id on route, start and review, and the caller-supplied reasons.

### Identify duplicates and tolerate interruption

The event id is the SHA-256 of a caller-supplied identity (`route:<ref>`, `start:<ref>`, `submit:<ref>`, `finish:<ref>`, `archive:<key>`, or an explicit test identity). The file is written to a `.tmp` sibling and published with `link`, which fails with `EEXIST` when that id already exists. The first file is left unchanged.

Readers only accept `^[a-f0-9]{64}\.json$`, so an interrupted staging file is ignored. A crash after the state write can still omit the event. A later call that reaches the same identity republishes it once:

- route throws `already exists` after the append
- a duplicate prompt increments `duplicatePrompts` and appends the start
- an identical submit returns `Already submitted` after the append
- a repeated finish or archive appends with the same identity

Thirty concurrent writers of fifteen identities produce fifteen duplicates and sixteen events. A replaced payload does not overwrite the original timestamp or reasons.

### Configure retention

`features.historyDays` defaults to `0`, which keeps events. A positive safe integer is the number of days. `0`, negatives, fractions, numeric strings and a top-level `historyDays` key all stay at `0` with no warning. Grouped wins when both are present.

On each published or duplicate append, when retention is positive, events whose timestamp is older than that many days are removed. The sweep does not run after a failed stage write. Run records and terminal task archives are separate files and are not removed. The expiry fixture plants an old event, a history archive and a run record, then checks that only the old event disappears.

## Commands and results

- `node --test test/workflow-history.test.mjs` — 6 passed
- `npm test` — 567 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale, so `npm run render` was not run
- `python3 -m mkdocs build --strict` from `docs-site` — passed

No commit and no push. `package.json` version was not changed.

## Concerns

Task field diffs use a fresh id. Once `upsertTask` has saved the new fields, a crash before the event link is not repaired by retrying the same patch, because the next diff is empty. Route, start, submit, finish and archive do repair that gap. Task and run records remain authoritative, and the configuration page says so.

When `features.historyDays` is positive, every successful or duplicate append reads the events directory to apply retention. The default `0` does not scan.

Invalid `historyDays` values keep events indefinitely and do not warn. That matches the documented rule that only a positive whole number expires events.
