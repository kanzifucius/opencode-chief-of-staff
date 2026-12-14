# COS-030 — Workflow history

Status: Complete · P1 · L

Depends on: COS-014, COS-017

## Scope and approach

Append timestamped event ID actor task run and reasons for lifecycle routing and review. Start in `src/store`, `src/policy`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Append timestamped event ID actor task run and reasons for lifecycle routing and review
- [x] Identify duplicates and tolerate interruption
- [x] Configure retention

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-014 and COS-017 complete. Run snapshots overwrite prior observations and terminal archives only cover closure. Publish immutable events alongside state writes with idempotent IDs and configurable expiry.

Events live under `events/<eventId>.json` and record a UTC timestamp, actor, task, run, action and reasons for lifecycle, routing and review. The id is the SHA-256 of a stable operation identity, published by an exclusive link so a duplicate does not replace the first file and an interrupted `.tmp` is ignored. `features.historyDays` defaults to `0` (keep). A positive whole number removes older events on the next append, including a duplicate append, and leaves run records and terminal archives intact. A top-level `historyDays` key is ignored.

Retries of route, start, submit, finish and archive republish a missing event once. Task field changes are not backfilled once the task file already matches.

Final checks: 567 tests, typecheck, generated-file check and strict MkDocs build passed. No render was required. No blockers. No commits.
