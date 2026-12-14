# COS-024 — Revision bound reviews

Status: Complete · P1 · M

Depends on: COS-023

## Scope and approach

Record reviewed revision including dirty changes. Start in `src/policy/review.ts`, `src/store/worktrees.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Record reviewed revision including dirty changes
- [x] Explain invalidation after edits
- [x] Retain unchanged reviews

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-023 complete. Verdicts have no source identity. Snapshot Git content at binding, compare at completion and revalidate stored decisions on task reads.

Reproduced a false pass after changing an untracked file during parallel reviews. Added per-run and per-verdict HEAD/content fingerprints, stale status and gate explanations. Exclude configured workflow state; check before explicit worktree removal so cleanup preserves a valid decision. Legacy unsnapshotted verdicts remain compatible.

Verified dirty tracked, staged and untracked edits, parallel completion, unchanged and legacy decisions, workflow writes and removal. Render, 554 tests, typecheck, render check, strict MkDocs and diff check passed. No blockers. Snapshot comparisons cannot detect edits reverted between observations.
