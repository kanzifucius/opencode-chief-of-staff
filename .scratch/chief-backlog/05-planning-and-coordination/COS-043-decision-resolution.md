# COS-043 — Decision resolution

Status: Ready for triage · P1 · M

Depends on: COS-042

## Scope and approach

Persist /decide selection and history. Start in `src/index.ts`, `src/routing/notes.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Persist /decide selection and history
- [ ] Recalculate affected tasks without clearing unrelated blockers
- [ ] Include decisions in handoffs

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
