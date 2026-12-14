# COS-012 — Task repository

Status: Complete · P1 · M

Depends on: COS-003

## Scope and approach

Expose get list create update archive behind a typed interface. Start in `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Expose get list create update archive behind a typed interface
- [x] Exercise Markdown and memory adapters
- [x] Retain coordinated writes

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-003 and COS-008 complete. Task writes derive patches under a file lock and run hooks afterwards. Close owns active-file removal. Wrap these operations in a repository and exercise both adapters against one contract.

Added TaskRepository using COS-011 TaskId, Markdown and memory adapters, shared patch and terminal record construction, and repository reads in the spec gate and writer. Shared tests cover conditional writes, concurrent updates, snapshot isolation, spec gating, archive retries, conflicts and new generations. Corrected the verification fixture to `pass` after the first run. Render, all 529 tests, typecheck, render check and diff check passed. Internal refactor; no documentation impact or blockers.
