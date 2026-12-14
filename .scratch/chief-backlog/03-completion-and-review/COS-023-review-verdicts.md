# COS-023 — Review verdicts

Status: Complete · P1 · M

Depends on: COS-014, COS-022

## Scope and approach

Track pending running passed changes requested inconclusive and failed independently per axis. Start in `src/policy/review.ts`, `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Track pending running passed changes requested inconclusive and failed independently per axis
- [x] Missing output cannot pass
- [x] Surface requested changes

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-014 and COS-022 are present. completeRun previously marked both axes finished on idle alone. Persist verdicts per axis from submissions or explicit report decisions and distinguish completed reviews from approval.

The original durable restart test passed without reviewer output. Axis sessions now record independent verdicts in task metadata and durable outcomes. Structured submissions take precedence; unchanged reports and missing or ambiguous decisions cannot approve. Requested changes appear in task_status and permit findings and repair but block normal delivery. Preserved legacy finished markers and single-review mode.

Concurrent, repeated, absent, failed and requested-change fixtures passed. Render, npm test (552 passed), typecheck, render --check, strict MkDocs and git diff --check passed. Diff reviewed. No blockers. Revision binding remains COS-024.
