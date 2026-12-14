# COS-007 — Checklist regeneration

Status: Complete · P1 · M

Depends on: COS-003

## Scope and approach

Coordinate writes per brief against latest tasks. Start in `src/store/session-tools.ts`, `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Coordinate writes per brief against latest tasks
- [x] Preserve manual text and all entries
- [x] Repeated sync is stable without recursion

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-003 complete. Independent regenerations can overwrite closed rows and normalise manual spacing. Lock the canonical brief after legacy task migration, reload records and replace only marked text.

Before the fix the two-store regression lost both closed rows. Shared filesystem locking now serialises regeneration per brief, after hook-suppressed migration. Unchanged blocks skip writes. The regression preserves both live and both completed entries, manual spacing and repeated sync. Render, 514 tests, typecheck, render check and strict MkDocs passed. Diff reviewed; no blockers or follow-ups.
