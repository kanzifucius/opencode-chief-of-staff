# COS-055 — Workflow read model

Status: Ready for triage · P1 · L

Depends on: COS-012, COS-016

## Scope and approach

Share status progress blockers reviews decisions spend and agents across UI and commands. Start in `src/tui.ts`, `src/tui/board.ts`, `src/store`. Verify the current behaviour before changing it.

## Acceptance criteria

- [ ] Share status progress blockers reviews decisions spend and agents across UI and commands
- [ ] Test consistent snapshots without repeated reads
- [ ] Assess plugin RPC

## Verification and handoff

- [ ] Exercise the criteria above with representative fixtures.
- [ ] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Record findings, changes, test results and blockers here.
