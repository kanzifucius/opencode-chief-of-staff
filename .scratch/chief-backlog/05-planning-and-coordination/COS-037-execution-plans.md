# COS-037 — Execution plans

Status: Ready for triage · P1 · L

Depends on: COS-009, COS-015

## Scope and approach

Derive plan from goal and graph without execution. Start in `src/store/tasks.ts`, `src/policy`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Derive plan from goal and graph without execution
- [ ] Distinguish ready running waiting and completed groups
- [ ] Report invalid edges

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
