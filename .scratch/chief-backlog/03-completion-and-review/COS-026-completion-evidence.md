# COS-026 — Completion evidence

Status: Complete · P1 · M

Depends on: COS-022

## Scope and approach

Associate tests types criteria reviews revisions and manual confirmations with task and run. Start in `src/policy`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Associate tests types criteria reviews revisions and manual confirmations with task and run
- [x] Distinguish reported versus observed
- [x] Explain missing and failed checks

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-022 complete. Submission stores free text only; add optional typed checks and derive provenance from the bound run. Leave requirements to COS-027.

Implemented optional reported checks, host revision and axis observations, and missing/failed diagnostics. Tested forged provenance, conflicting outcomes and legacy text. Render, suite (557 tests, zero failures), typecheck, render check, strict docs and diff check passed. No blockers.
