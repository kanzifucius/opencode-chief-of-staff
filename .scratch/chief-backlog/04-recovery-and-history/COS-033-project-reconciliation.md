# COS-033 — Project reconciliation

Status: Complete · P1 · L

Depends on: COS-008, COS-014

## Scope and approach

Compare runs tasks worktrees reports closures dependencies and checklists read-only. Start in `src/store`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Compare runs tasks worktrees reports closures dependencies and checklists read-only
- [x] Categorise inconsistencies with remedies
- [x] Avoid misclassifying live work

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-008 and COS-014 are complete. Runs, tasks, worktrees, reports, closure journals, `blockedBy`, and session checklists already persist separately. Close deletes reports and the worktree record only after the journal advances, and a running task, an unfinished run, or a pending edge is healthy. Comparison belongs in `src/store/reconcile.ts` as a read. Remedies name the later recovery actions and do not change files. A held `tasks/<id>.md.lock` hides that task so a close still inside the lock is not reported as interrupted.

`reconcileProject(store)` returns `{ consistent, findings }`. Each finding has `category`, `remedy` (`resume-closure`, `rebuild-checklist`, `reassociate-worktree`, `resolve-orphan`, or `reconcile-dependency`), and `summary`. Live queued, running, blocked, needs-decision, in-review, and done tasks are healthy while the records agree. An unfinished run, a pending or completed dependency, a matching checklist line, a matching worktree, a cleanup journal whose task file is gone, and a journal for an older generation are not findings. A journal before checklist with no task file uses `resolve-orphan` because `task_close` will refuse. COS-030, COS-031, and COS-032 working-tree changes were left in place.

Checks: `node --test test/project-reconcile.test.mjs` 9 passed; `npm test` 594 passed, 0 failed; `npm run typecheck` passed; `node scripts/render.mjs --check` passed (no generated file was stale); `python3 -m mkdocs build --strict` from `docs-site` passed; `git diff --check` passed. No commit and no push. `package.json` was not version-bumped.

A lock left by a crash hides that task until the lock directory is removed. Missing claimed reports use `resolve-orphan`; the summary says to restore the file. See the report.
