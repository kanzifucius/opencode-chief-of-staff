# COS-010 — Resumable task closure

Status: Complete · P0 · L

Depends on: COS-003, COS-008

## Scope and approach

Persist validated archive wiki worktree checklist and cleanup stages. Start in `src/tools/close.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Persist validated archive wiki worktree checklist and cleanup stages
- [x] Interrupt and retry each without duplicate wiki entries
- [x] Preserve worktree checks and outcome

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-003/008 complete. Close appends blindly and loses retry context on task deletion. Journal by archive generation under the task lock and atomically mark wiki entries.

Implemented six checkpoints, retained binding through removal, atomic wiki markers and task-last cleanup. Fault injection at each checkpoint with concurrent retries, real brief and identical ID reuse passed. 524/524 tests; render, typecheck, generated check, strict MkDocs and diff check passed. No blockers. Stale lock recovery documented.
