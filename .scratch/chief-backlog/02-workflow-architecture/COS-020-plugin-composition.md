# COS-020 — Plugin composition

Status: Complete · P2 · M

Depends on: COS-018, COS-019

## Scope and approach

Separate services agents tools commands and hook registration. Start in `src/index.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Separate services agents tools commands and hook registration
- [x] Test home versus worktree order
- [x] Document runtime ownership

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-018 and COS-019 complete. Baseline: 543 tests passed. Captured home and child registration order before extraction. Split services, commands, agents, tools and hooks under `src/plugin`, documenting runtime ownership in its README. Regression covers hook order and direct PR tools. Render, 544 tests, typecheck, render check and diff check passed. No docs-site changes or blockers.
