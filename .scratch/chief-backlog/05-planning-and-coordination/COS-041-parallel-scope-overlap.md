# COS-041 — Parallel scope overlap

Status: Ready for triage · P2 · M

Depends on: COS-037, COS-040

## Scope and approach

Compare files modules and contracts before delegation. Start in `src/routing/gates.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Compare files modules and contracts before delegation
- [ ] Name conflicts and suggest sequencing or shared prerequisite
- [ ] Allow intentional overlap

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
