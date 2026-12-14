# COS-029 — Completion readiness

Status: Complete · P2 · M

Depends on: COS-027, COS-028

## Scope and approach

Add read-only /chief-check for active and archived tasks. Start in `src/tools/close.ts`, `src/index.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Add read-only /chief-check for active and archived tasks
- [x] Reuse close policy
- [x] Show evidence reviews findings and next action

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-027 and COS-028 are complete. Only close exposes refusals; share its preflight with a read-only command and inspect retained history for archived tasks.

Shared transition, evidence, Red and worktree checks. New archives retain criteria and reported checks; older records show unavailable evidence. Verified refusal parity, ready and archived output and unchanged file snapshots. Updated command inventories and tools reference. Render, 561 tests, typecheck, render check, strict docs and diff check passed. No blockers.
