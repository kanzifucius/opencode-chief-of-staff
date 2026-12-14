# COS-005 — Parallel review completion

Status: Complete · P0 · M

Depends on: COS-003

## Scope and approach

Aggregate both axes inside the mutation. Start in `src/hooks/idle.ts`, `src/policy/review.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Aggregate both axes inside the mutation
- [x] Test simultaneous and reversed completion
- [x] Duplicate events preserve progress

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-003 already aggregates axes inside upsertTask. Real idle hook tests reached pending correctly but replay reset confirmed to pending. Persist the latest completed session per axis and recognise repeats inside the mutation. Both orders and concurrent completion pass, including partial duplicates, all three decisions, done status and a fresh review. Older records lack session IDs until the next completion.

Render, 512 tests, typecheck, render check, strict docs build and diff review passed. No blockers.
