# COS-021 — Report status parsing

Status: Complete · P0 · S

Depends on: None

## Scope and approach

Recognise explicit legacy declarations outside quotes and fences. Start in `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Recognise explicit legacy declarations outside quotes and fences
- [x] Handle conflicting and missing declarations
- [x] Test examples cannot override real status

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

Reproduced a quoted `> status: done` overriding `status: blocked`. The shared parser now accepts standalone case-insensitive declarations outside code and quotes. Last valid declaration wins; missing returns undefined. Idle continuation now uses the same parser as idle completion and task status. Added regression fixtures and troubleshooting guidance.

Render, all 515 tests, typecheck, render check, strict docs build and diff check passed. Reviewed changes. No blockers or follow-ups.
