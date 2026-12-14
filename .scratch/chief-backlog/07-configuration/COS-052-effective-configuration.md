# COS-052 — Effective configuration

Status: Ready for triage · P2 · M

Depends on: COS-051

## Scope and approach

Add /chief-config grouped by capability and active profile. Start in `src/config/resolve.ts`, `src/index.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Add /chief-config grouped by capability and active profile
- [ ] Show defaults preset overrides ignored and deprecated keys
- [ ] Match runtime

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
