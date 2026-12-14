# COS-063 — Regression infrastructure

Status: Complete · P0 · L

Depends on: None

## Scope and approach

Build deterministic independent stores and interruption fixtures without sleeps. Start in `test/harness.mjs`, `src/store`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Build deterministic independent stores and interruption fixtures without sleeps
- [x] Cover lifecycle concurrent updates reviews checklist and duplicate completion
- [x] Expand with fixes without committing red tests

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

No prerequisites. Exercise shared files through independent handles and control write ordering explicitly so regressions can be reproduced without timing assumptions.

`test/harness.mjs` adds fresh handles, a one-shot barrier and handle-local path interruption. `test/store-regression.test.mjs` exercises simultaneous updates to distinct tasks, both review orders with a failed write and retry, post-save checklist interruption, explicit regeneration and duplicate closed-ledger updates. A live done task and a closed ledger entry are distinct.

COS-003/005: reproduced lost updates outside the suite by loading one in-review record twice before either save, saving spec completion then standards from the stale snapshot. Only standards survived. Add same-task mutation tests requiring both axes with the fix. COS-007/010: interrupting session access after task persistence leaves a recovery gap; test automatic reconciliation and full closure replay with those fixes. Current coverage exercises explicit recovery and ledger replay only.

Focused 4/4; npm run render, npm test (495 passed, none skipped), npm run typecheck, render --check and git diff --check passed. Reviewed changes; test-only, no docs build required. No blockers.
