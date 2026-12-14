# COS-004 — Task ID allocation

Status: Complete · P0 · S

Depends on: COS-003

## Scope and approach

Reserve and create together. Start in `src/tools/open.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Reserve and create together
- [x] Parallel IDs are unique
- [x] Handle duplicate requests and failed reservations

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-003 complete. The taken-ID snapshot precedes an unconditional upsert. Check ownership in the locked mutation and retry automatic collisions only.

Before the fix, eight parallel opens returned one ID and both explicit requests succeeded. The locked callback now refuses existing records; automatic opens retry with a suffix and recheck cycles. Independent-store tests verify distinct records, one explicit winner and immediate reuse after an injected mutation failure. Updated troubleshooting. Render, 509 tests, typecheck, render check and strict docs build passed. Diff reviewed. No blockers or follow-ups.
