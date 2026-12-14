# COS-016 — Independent state dimensions

Status: Complete · P1 · L

Depends on: COS-015

## Scope and approach

Separate execution assurance delivery and intervention. Start in `src/store/tasks.ts`, `src/tui/board.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Separate execution assurance delivery and intervention
- [x] Derive one display status
- [x] Preserve legacy records and prior execution while awaiting decisions

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-015 complete. applyTaskPatch overwrites execution on a pause or review. Persist independent dimensions and project the existing status for readers.

The board consumes the projected status from the store. Delivery retains prStatus. Initial checks exposed legacy status edits and header ordering; the codec now stores only hidden dimensions. Added pause, review, PR and six legacy round-trip fixtures. Render, 538 tests, typecheck, render check, strict docs and diff check passed. No blockers. Central engine deferred to COS-017.
