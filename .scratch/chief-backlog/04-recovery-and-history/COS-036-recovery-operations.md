# COS-036 — Recovery operations

Status: Complete · P2 · M

Depends on: COS-034, COS-035

## Scope and approach

Offer targeted checklist rebuild closure resume worktree reassociation orphan resolution and dependency reconciliation. Start in `src/store`, `src/tools`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Offer targeted checklist rebuild closure resume worktree reassociation orphan resolution and dependency reconciliation
- [x] Test idempotency and preservation of work
- [x] Summarise each action

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-034 and COS-035 are in the working tree. `reconcileProject` names the five remedies and does not write. `recommendContinuation` recommends continuation and does not write. Checklist regeneration already lives in `syncSessionChecklist`. Interrupted closes already resume through `task_close`.

`recoverProject` in `src/store/recover.ts` reads `reconcileProject` and applies one remedy, or all five. Order is worktree, closure, dependency, checklist, then orphan. The checklist is rebuilt from the task records after dependency edges are corrected. `/chief-recover` registers beside `/chief-resume`. `/chief-doctor` and `/chief-resume` stay read-only. `/chief recover` is not an alias. `recommendContinuation` is not called.

Each action is idempotent. A second pass writes nothing when the first pass settled the record, and it repeats a skip when changing the record would drop work. Checklists keep hand-written brief sections and closed ledger lines. Closure resume calls `task_close` and leaves a refused close on disk. Worktree recovery never deletes a directory. A misnamed worktree record is not moved while that task's close still owns it, and it is not moved when the task file is already gone, so the journal binding is left as `task_close` recorded it. Orphan recovery keeps reports, unreadable JSON, and worktree directories. Dependency recovery drops an edge only when the blocker is already completed on another brief. Cycles, missing blockers, and unsuccessful blockers stay.

Checks: `npm test` 617 passed, 0 failed. `npm run typecheck` passed. `node scripts/render.mjs --check` passed. `python3 -m mkdocs build --strict` from `docs-site` passed. `git diff --check` passed. No generated file was stale. `package.json` was not version-bumped. No commit and no push.
