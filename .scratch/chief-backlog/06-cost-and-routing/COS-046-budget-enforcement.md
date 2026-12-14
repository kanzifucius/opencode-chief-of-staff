# COS-046 — Budget enforcement

Status: Ready for triage · P1 · M

Depends on: COS-045

## Scope and approach

Notify ask or pause new delegation at configured limits. Start in `src/routing/gates.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Notify ask or pause new delegation at configured limits
- [ ] Distinguish in-flight and final costs
- [ ] Record reasons and overrides

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
