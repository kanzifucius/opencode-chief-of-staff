# COS-015 — Task lifecycle

Status: Complete · P1 · M

Depends on: COS-013

## Scope and approach

Characterise current statuses and requireReview behaviour. Start in `src/store/tasks.ts`, `src/policy`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Characterise current statuses and requireReview behaviour
- [x] Define pure transitions for opening delegation completion review changes decisions and closure
- [x] Document invalid transitions

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-013 complete. Status rules span run completion, refresh and writes. Pin compatibility first, then extract pure event rules without a central engine.

Two baseline fixtures passed before extraction. All six statuses retained; requireReview is inert even when false. Finished single or dual review satisfies policy. Extracted pure rules in policy/task-lifecycle.ts and wired opening, prompt, run/refresh and closure. Documented precedence and refusals in reference/tools.md. Render, 536 tests, typecheck, render check, strict docs and diff check passed. No blockers. State dimensions and engine deferred to COS-016/017.
