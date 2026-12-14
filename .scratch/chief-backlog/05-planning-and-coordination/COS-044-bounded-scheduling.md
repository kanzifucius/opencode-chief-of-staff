# COS-044 — Bounded scheduling

Status: Ready for triage · P2 · L

Depends on: COS-037, COS-041, COS-042

## Scope and approach

Select ready non-conflicting tasks within availability and concurrency limits. Start in `src/routing`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Select ready non-conflicting tasks within availability and concurrency limits
- [ ] Prevent duplicate scheduling
- [ ] Explain choices and make automation configurable

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
