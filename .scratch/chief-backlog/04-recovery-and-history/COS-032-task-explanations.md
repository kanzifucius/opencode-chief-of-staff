# COS-032 — Task explanations

Status: Complete · P1 · M

Depends on: COS-017

## Scope and approach

Add /chief-explain showing blockers review rules and routing profile facts. Start in `src/policy`, `src/routing`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Add /chief-explain showing blockers review rules and routing profile facts
- [x] Recommend a next action

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-017 is complete. COS-030 and COS-031 stayed in the working tree. `/chief-check` and `/chief-history` register from `src/plugin/commands.ts` when `features.init` is on. There was no explain command. Blockers, review rules, and profile routing already live in policy and routing. The command reads those facts and does not add a workflow.

`/chief-explain <task-id>` is read-only and uses the same session reply path as `/chief-check`. An active task file wins over an archive. Blockers come from `frontierRefusal`, review and findings policy, install failure, model mismatch, the soft budget, and completion requirements. Review rules come from `reviewRequired`, `finishVerifyRequired`, `pendingAxes`, and `mandatoryBlock`. Routing facts come from the session profile, `nextProfile`, and the latest routing event. The next action is the first of those gates. A review that has settled with requested changes recommends `task_findings` rather than sending that axis again.

Checks: `npm test` 585 passed, `npm run typecheck`, `node scripts/render.mjs --check`, `python3 -m mkdocs build --strict`, and `git diff --check`. No generated files were stale. No commit.

Terminal archives do not store `blockedBy` or `route_profile`. An archived-only reply says so and still shows retained review facts, the session profile, and the latest routing event when one exists.
