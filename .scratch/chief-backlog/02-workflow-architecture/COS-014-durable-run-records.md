# COS-014 — Durable run records

Status: Complete · P1 · L

Depends on: COS-011, COS-012

## Scope and approach

Persist run task sessions agent requested and actual model timestamps outcome report and spend. Start in `src/routing/router.ts`, `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Persist run task sessions agent requested and actual model timestamps outcome report and spend
- [x] Retain retries and parallel runs independently
- [x] Identify interrupted and duplicate events

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-011 and COS-012 complete. Pending references were memory-only and the task's latest session and model could overwrite parallel siblings. Persist per-reference records and recover by child session.

Added locked run records and a hashed child index, with legacy task fallback. Restart and replay fixtures exposed an unnecessary continuation steer for the first finished axis; completed axes now finish independently. Missing required reports identify interruption; unfinished timestamps alone cannot prove a crash. Fresh retries retain separate references.

Final checks: render, 533 tests, typecheck, generated-file check, strict MkDocs build and diff check passed. No blockers. No commits.
