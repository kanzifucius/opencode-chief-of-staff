# COS-009 — Dependency resolution

Status: Complete · P0 · M

Depends on: COS-001, COS-008

## Scope and approach

Distinguish satisfied pending missing and abandoned. Start in `src/store/tasks.ts`, `src/tools/open.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Distinguish satisfied pending missing and abandoned
- [x] Explain legacy missing records
- [x] Tools and board agree

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-001 and COS-008 complete. The frontier deletion fixture demonstrates that absence currently unlocks work. Use one active/history index for readiness and diagnostics.

Reproduced missing rejection before the fix. Shared brief-scoped index prefers active records then newest history. Only done/completed satisfies an edge. Updated open, tickets, status, routing, close notifications and board; targeted status no longer recreates archived or missing blockers. Covered legacy deletion, ID reuse and all unsuccessful outcomes. Updated reference and flow docs.

Passed render, npm test (518/518), typecheck, render --check, strict MkDocs and git diff --check. Reviewed diff. No blockers. Same-brief edges follow the current generation; use fresh IDs for unrelated work.
