# COS-013 — Task Markdown codec

Status: Complete · P1 · M

Depends on: COS-012

## Scope and approach

Extract parse and render from domain types status and dependencies. Start in `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Extract parse and render from domain types status and dependencies
- [x] Round-trip legacy fixtures
- [x] Keep domain independent of filesystem

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-012 complete; all four repository tests passed before extraction. The store mixes Markdown compatibility, dependency resolution and status policy with I/O. Extract a codec and filesystem-free domain behind the existing exports.

Extracted task-types, task-domain and task-codec. Kept compatibility exports and moved review completion into filesystem-free finish policy. Legacy body-only and flat spend fixtures round-trip. Fixed a missing seamsEmpty import caught by verification. Render, 531 tests, typecheck, generated-file check and diff check passed. Diff reviewed. No behaviour or docs changes; no blockers.
