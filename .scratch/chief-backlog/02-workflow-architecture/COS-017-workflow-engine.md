# COS-017 — Workflow engine

Status: Complete · P1 · L

Depends on: COS-015, COS-016

## Scope and approach

Implement deterministic transition of task event and policy. Start in `src/policy`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Implement deterministic transition of task event and policy
- [x] Return state effects reasons and actionable refusals
- [x] Test without host or filesystem

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-015/016 complete. Patch projection reads the clock and close gates live in the tool. Move projection and lifecycle decisions behind pure events; keep timestamps and I/O in adapters.

Implemented pure patch, run-finished and close events. Close effects carry the terminal outcome; journal, worktree and report checks stay in the tool. Extracted pure axis helpers with compatibility exports. Host-free fixtures cover repeatability, intervention recovery, PR preservation and refusal gates. Render, 540 tests, typecheck, render check, strict docs build and diff check passed. No blockers.
