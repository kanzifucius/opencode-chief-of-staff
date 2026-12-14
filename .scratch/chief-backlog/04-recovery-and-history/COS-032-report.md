# COS-032 report

Status: DONE_WITH_CONCERNS

Suggested commit subject: `feat(commands): add /chief-explain for blockers and routing`

## Files changed

- `src/policy/explain.ts` — review rules, blocker lines, and the next action from existing finish and completion policy
- `src/routing/explain.ts` — session profile, route cursor, next profile after a failed verify, and model-mismatch facts
- `src/tools/explain.ts` — read-only `/chief-explain` reply for an active or archived task
- `src/plugin/commands.ts` — registers `/chief-explain` beside `/chief-check` when `features.init` is on
- `test/chief-explain.test.mjs` — blockers, review axes, profile advance, last profile, install, mismatch, budget, archive, and read-only command fixtures
- `test/chief-close.test.mjs`, `test/chief-init-setup.test.mjs`, `test/pattern.test.mjs` — command lists include `chief-explain`
- `docs-site/docs/reference/commands.md` — command row and registration list
- `docs-site/docs/reference/tools.md` — task explanation section
- `docs-site/docs/reference/configuration.md` — explain reads task, review, and routing facts and does not write
- `docs-site/docs/guides/architecture.md` — command list
- `docs-site/docs/guides/model-routing.md` — profile facts the command prints
- `.scratch/chief-backlog/04-recovery-and-history/COS-032-task-explanations.md` — criteria ticked, status Complete
- `.scratch/chief-backlog/PROGRESS.md` — COS-032 ticked

COS-030 and COS-031 working-tree changes were left in place. `package.json` was not version-bumped. No commit and no push.

## Criteria

### Add /chief-explain showing blockers, review rules, and routing profile facts

The command is registered in the same init-gated block as `/chief-check`. With a task id it loads the active task, or the newest archive when there is no active file. Blockers include open `blockedBy` edges (`frontierRefusal` when `features.frontier` is on, the recorded edges when it is off), worker-reported blocked and needs-decision status, a stale review, pending or unreproduced findings, mandatory findings, a failed install, a refused model mismatch, the soft budget, completion requirements, and a missing verify pass on a done task. Review rules state that review and a passing `task_verify` are required before close or `task_pr`, whether `features.reviewAxes` sends two axes or one `[review]`, the stored verdicts, and the mandatory-findings rule. Routing facts list the session profile and its role models (the same lines as `/profile`), the task route profile, the profile `nextProfile` would use after a failed verify, the last recorded route, and the latest routing event when one exists. A missing id is refused with the usage line. The slash command posts that text through the same session reply path as `/chief-check`, including `delivery`, and a thrown read is reported as `Explain failed: …`. The fixture that runs the command snapshots the home directory before and after and requires the files to be unchanged.

### Recommend a next action

The reply ends with one `Next:` line. The choice is the first existing gate that would refuse the usual step: an open frontier, a blocked or needs-decision status, a failed install, a refused model mismatch, a stale review, an unfinished review, pending findings, a mandatory finding, the last-profile verify refusal, a missing size or complexity record, an open design choice, an unreproduced bug, the soft budget, a missing verify pass, a completion requirement, or `/chief-check` before `/chief-close` when those gates are clear. A review that has settled with requested changes recommends `task_findings` rather than sending that axis again. A failed verify that can advance names the next profile on the implement recommendation.

## Commands and results

- `node --test test/chief-explain.test.mjs` — 11 passed
- `npm test` — 585 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale, so `npm run render` was not required
- `python3 -m mkdocs build --strict` from `docs-site` — passed
- `git diff --check` — passed

The first `npm test` in the sandbox failed because `git init` could not write hooks (`Operation not permitted`). The same suite outside the sandbox passed.

## Concerns

Terminal archives do not store `blockedBy` or `route_profile`. An archived-only explanation says those facts are absent. It still shows the review fields the archive keeps, the session profile, and the latest routing event when one exists. An active file takes precedence, as `/chief-check` does.

`/chief explain` is not a dispatcher alias. The command is `/chief-explain`, matching `/chief-check`.
