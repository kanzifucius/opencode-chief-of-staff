# COS-028 — Acceptance traceability

Status: Complete · P2 · M

Depends on: COS-026

## Scope and approach

Link stable criterion IDs to independent evidence. Start in `src/tools/open.ts`, `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Link stable criterion IDs to independent evidence
- [x] Identify pending criteria
- [x] Handle edits and legacy text

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-026/027 complete. AC is free text and reported checks have no link to it. Add explicit IDs with text-bound verification through the existing completion gate.

Implemented opt-in @criteria: syntax, exact ID and text matching against spec or combined reviewer submissions, and pending IDs in task_status. Legacy text remains ungated. Fixtures cover edits, reordering, duplicate IDs, conflicting outcomes, new work and configured requirements. Updated prompts and tools reference. Render, 560 tests, typecheck, render check, strict MkDocs and diff check passed. Reviewed diff; no blockers.
