# COS-064 — Domain property tests

Status: Complete · P2 · M

Depends on: COS-015, COS-017

## Scope and approach

Generate reproducible graphs and events without host. Start in `src/policy`, `src/store/tasks.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Generate reproducible graphs and events without host
- [x] Check cycles invalid transitions duplicate spend closure and stale reviews where supported
- [x] Bound CI runtime

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-015 and COS-017 complete. Extend example coverage with bounded seeded histories against pure domain functions.

`test/domain-properties.test.mjs` runs 64 fixed seeds per property, reporting the failing seed. Bounds: nine nodes, 16 spend snapshots with duplicate delivery, 12 workflow rounds. The graph oracle checks any reachable cycle, matching traversal even when the edited node is outside the cycle. Invalid closure attempts must emit no effects; forced completion is refused. Deferred revision-based stale review checks (no review revision in the workflow) and arbitrary patch rejection (patches project state without a refusal contract).

Render, all 547 tests, typecheck and render check passed. Reviewed changes; no behaviour or site changes.
