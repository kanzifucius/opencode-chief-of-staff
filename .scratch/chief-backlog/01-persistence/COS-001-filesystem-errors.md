# COS-001 — Filesystem errors

Status: Complete · P0 · S

Depends on: None

## Scope and approach

Only missing optional records are absent. Start in `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Only missing optional records are absent
- [x] Surface other failures with path context
- [x] Test unreadable directories

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

No prerequisites. Broad catches hide failed reads and listings. Limit optional fallbacks to ENOENT and retain path context.

Reproduced listTasks returning [] for a regular file. Shared optional readers now propagate other errors across store and consumer paths. Six fixtures compare missing records and directories with EISDIR and ENOTDIR. Corrected the listing fixture to create the temporary store root. Render, 501 tests, typecheck, render check, strict docs build and diff check passed. No blockers or follow-ups.
