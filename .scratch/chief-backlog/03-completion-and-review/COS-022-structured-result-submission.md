# COS-022 — Structured result submission

Status: Complete · P1 · L

Depends on: COS-014, COS-017, COS-021

## Scope and approach

Validate task_submit status summary evidence changed files and issues by run. Start in `src/tools`, `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Validate task_submit status summary evidence changed files and issues by run
- [x] Define duplicate handling
- [x] Retain Markdown and legacy path

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-014, 017 and 021 complete. Idle currently reads shared Markdown only. Bind validated submissions to the caller under the durable run lock, render Markdown and prefer the stored claim in the existing workflow.

Implemented in task_submit and completeRun. Identical retries succeed; conflicts and late first submissions fail. Verified malformed fields, session/task mismatch, concurrent retries, Markdown precedence, review gating and legacy fallback. Render, 550 tests, typecheck, generated-file check, strict docs and git diff --check passed. No blockers.
