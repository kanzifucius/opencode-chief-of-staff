# COS-006 — Concurrent spend accounting

Status: Complete · P0 · S

Depends on: COS-003

## Scope and approach

Merge latest spend by session. Start in `src/store/cost.ts`, `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Merge latest spend by session
- [x] Replace cumulative observations without double counting
- [x] Preserve missing observations

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-003 already merges sessions inside the locked task mutation. Test concurrent review sessions: COS-005's duplicate completion guard also skips updated spend. Keep review state protected while merging observations.

Reproduced stale cost 3 instead of 5. Replayed reviews now patch spend only. Partial observations retain omitted counters from the locked record. Covered both completion orders, concurrent idle, duplicates, updates, missing data and explicit zero. Updated model routing guide. Render, 513 tests, typecheck, render check, strict docs and diff check passed. No blockers or follow-ups.
