# COS-048 — Progressive escalation

Status: Ready for triage · P2 · M

Depends on: COS-047

## Scope and approach

Recommend context approach agent or human escalation. Start in `src/policy/continuation.ts`, `src/routing`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Recommend context approach agent or human escalation
- [ ] Respect profiles and budgets
- [ ] Record reasons and bound retries

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
