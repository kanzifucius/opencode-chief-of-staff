# COS-019 — Application operations

Status: Complete · P1 · L

Depends on: COS-017

## Scope and approach

Share typed open delegate and close operations across adapters. Start in `src/tools`, `src/routing`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Share typed open delegate and close operations across adapters
- [x] Separate formatting
- [x] Test equivalent command and tool decisions

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-017 complete. Operations currently live beside host schemas and narration. Move orchestration into application modules, retain adapter exports and compare both close paths.
Extracted typed open, delegate and close operations with existing workflow and routing gates. Only close has equivalent command and tool paths; tested refusal and forced close with completed review. Render, 543 tests, typecheck, generated check and diff check passed. No user-facing change, docs unaffected. No blockers.
