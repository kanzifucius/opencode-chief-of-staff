# COS-011 — Typed identifiers

Status: Complete · P1 · S

Depends on: None

## Scope and approach

Parse branded task session brief run worktree and delegation IDs at boundaries. Start in `src/store`, `src/routing`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Parse branded task session brief run worktree and delegation IDs at boundaries
- [x] Type-check representative mixups
- [x] Preserve serialisation

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

No prerequisites. Plain strings allow accidental identifier swaps. Reuse existing validation at store and routing boundaries and keep the wire values as strings.

Added six parsers, narrowed store guards, routed task and activity IDs, and preserved task-keyed worktree writes. No run field exists yet; use parseRunId when one is introduced. JSON fixtures round-trip unchanged. Type fixtures reject four swaps. Render, 525 tests, typecheck, render --check and git diff --check passed. No public documentation changes or blockers.
