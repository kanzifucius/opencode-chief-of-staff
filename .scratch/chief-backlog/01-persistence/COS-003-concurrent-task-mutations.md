# COS-003 — Concurrent task mutations

Status: Complete · P0 · L

Depends on: COS-002

## Scope and approach

Read latest state inside a cross-instance per-task mutation. Start in `src/store/tasks.ts`, `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Read latest state inside a cross-instance per-task mutation
- [x] Bound waits and recover after errors
- [x] Preserve concurrent unrelated changes

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-002 complete. Concurrent title and session patches from independent stores lost the session despite atomic replacement. Lock each task before reading, derive idle changes inside the lock and release before checklist hooks.

Implemented per-task directory locks with a three-second deadline and finally cleanup. Idle, status and checklist backfill derive changes from locked state. Abrupt termination may leave a lock; manual recovery documented. Tests cover paused writers, process timeout, independent tasks, failure and nested hooks. All 506 tests passed; render, typecheck, render check, strict docs build and diff check passed. No blockers.
