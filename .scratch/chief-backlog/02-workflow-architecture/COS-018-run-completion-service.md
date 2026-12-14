# COS-018 — Run completion service

Status: Complete · P1 · L

Depends on: COS-014, COS-017

## Scope and approach

Extract completeRun from host collection. Start in `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Extract completeRun from host collection
- [x] Preserve spend model certification and review on duplicate events
- [x] Continue from committed state

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-014 and COS-017 complete. Idle currently mutates tasks before detecting durable duplicates and continues from a local status. Move completion under the run lock and decide from the saved task.

Extracted completeRun using the COS-017 status adapter, serialised durable observations and used the committed task for continuation. Replays refresh spend only. Added direct strict mismatch and review replay fixtures. Baseline 540 tests; final 542 passed. Render, typecheck, generated check, strict docs build and diff check passed. No blockers.
