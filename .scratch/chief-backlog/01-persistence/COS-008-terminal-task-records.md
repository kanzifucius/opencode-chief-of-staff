# COS-008 — Terminal task records

Status: Complete · P0 · M

Depends on: COS-002

## Scope and approach

Archive ID title session time revision review and spend. Start in `src/tools/close.ts`, `src/store`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Archive ID title session time revision review and spend
- [x] Distinguish completed cancelled abandoned and superseded
- [x] Expose history outside active board

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-002 complete. Close currently removes the worktree and task with only an optional wiki summary. Persist structured history after gates and before removal.

Implemented atomic history and listTaskHistory under the task lock. File identity plus content hash distinguishes unchanged retries from recreated IDs. Forced closure defaults to abandoned. Tested all outcomes, legacy reuse, refusal, wiki failure/retry and board isolation. Render, 517 tests, typecheck, render check, strict docs and diff check passed. No blockers. Dependency resolution and resumable cleanup remain separate tickets.
