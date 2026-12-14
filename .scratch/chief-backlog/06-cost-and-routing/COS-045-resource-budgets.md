# COS-045 — Resource budgets

Status: Ready for triage · P1 · M

Depends on: COS-006, COS-014

## Scope and approach

Group optional session task concurrency and attempt limits. Start in `src/config`, `src/store/cost.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Group optional session task concurrency and attempt limits
- [ ] Derive spend from runs with unknown distinct from zero
- [ ] Preserve defaults

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
