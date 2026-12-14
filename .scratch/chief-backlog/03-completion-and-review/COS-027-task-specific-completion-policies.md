# COS-027 — Task specific completion policies

Status: Complete · P1 · M

Depends on: COS-026

## Scope and approach

Define configurable checks for implementation bugs research docs design and review. Start in `src/policy`, `src/config`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Define configurable checks for implementation bugs research docs design and review
- [x] Distinguish low and high impact
- [x] Explain missing requirements

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-026 complete. Typed evidence exists but does not gate completion. Add opt-in category and stakes requirements shared by run completion, PR and close.

Implemented grouped completion.requirements with additive high-stakes checks, per-category and per-axis run snapshots and actionable diagnostics. Shared by run completion, findings clearance, normal PR and completed close. Legacy records remain compatible. Documented in reference/tools.md. Six category fixtures, stakes, failed checks, reload and axis isolation covered. Render, 559 tests, typecheck, generated-file check, strict MkDocs build and diff check passed. No blockers or follow-ups.
