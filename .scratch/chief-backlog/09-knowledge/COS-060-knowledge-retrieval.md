# COS-060 — Knowledge retrieval

Status: Ready for triage · P2 · L

Depends on: COS-040, COS-059

## Scope and approach

Select relevant records deterministically by repository module scope category and decisions. Start in `src/routing/notes.ts`, `src/policy`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Select relevant records deterministically by repository module scope category and decisions
- [ ] Explain matches
- [ ] Bound context and exclude unrelated history

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
