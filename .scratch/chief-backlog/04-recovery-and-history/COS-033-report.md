# COS-033 report

Status: DONE_WITH_CONCERNS

Suggested commit subject: `feat(store): add read-only project reconciliation`

## Files changed

- `src/store/reconcile.ts` — read-only comparison of runs, tasks, worktrees, reports, closures, dependencies, and checklists
- `src/store/runs.ts` — exports `runSessionKey` so the child-session index is hashed the same way as `bindRun`
- `test/project-reconcile.test.mjs` — live work, closures, worktrees, runs, reports, dependencies, and checklists
- `docs-site/docs/guides/architecture.md` — store rows and the reconciliation section
- `docs-site/docs/reference/tools.md` — `reconcileProject` contract
- `docs-site/docs/reference/troubleshooting.md` — interrupted close and the task lock
- `.scratch/chief-backlog/04-recovery-and-history/COS-033-project-reconciliation.md` — criteria ticked, status Complete
- `.scratch/chief-backlog/PROGRESS.md` — COS-033 ticked

COS-030, COS-031, and COS-032 working-tree changes were left in place. `package.json` was not version-bumped. No commit and no push. No repair command was added.

## Public function

Later tickets should call `reconcileProject(store)` from `src/store/reconcile.ts`.

It returns `{ consistent, findings }`. `consistent` is true when `findings` is empty. Each finding has:

- `category`: `run`, `task`, `worktree`, `report`, `closure`, `dependency`, or `checklist`
- `remedy`: `resume-closure`, `rebuild-checklist`, `reassociate-worktree`, `resolve-orphan`, or `reconcile-dependency`
- `summary`: one British English sentence naming the records and the recovery
- `task`, `runId`, and `session` when the finding belongs to one

The function does not write, delete, or repair. COS-034 can group the findings. COS-036 can dispatch on `remedy`.

## How each acceptance criterion is met

### Compare runs, tasks, worktrees, reports, closures, dependencies, and checklists read-only

`reconcileProject` loads task markdown, terminal archives, run records, the child-session index, worktree records, report filenames, closure journals, and session briefs. It does not call `save`, `upsertTask`, or checklist sync. The live fixture and the runs fixture snapshot the state directory before and after the call and require the files to be unchanged.

Runs are orphans when they name no active task, archive, or closure, when they have no task id, or when the child-session index is missing or points at another run. A finished active run that recorded a report (`reportWritten` or a `result`) flags a missing file. Reports left after an archive, and report files with no task, archive, or closure, are orphans. Worktrees are compared on path, branch, repo, filename, a shared path, a missing directory, and a missing record. Closures use the generation key from `taskGeneration`, the same rule as `task_close`. Dependencies use `resolveDependencies` and `blockedByCycle`. Checklists are compared with `entryFromTask`.

### Categorise inconsistencies with remedies

| What disagreed | Category | Remedy |
| --- | --- | --- |
| Run record or session index | `run` | `resolve-orphan` |
| Unreadable task or history file | `task` | `resolve-orphan` |
| Worktree path, branch, repo, or missing record while the task is not closing | `worktree` | `reassociate-worktree` |
| Worktree left after archive, or a record with no task | `worktree` | `resolve-orphan` |
| Claimed report missing, or a report file left behind | `report` | `resolve-orphan` |
| Journal at checklist or later, or an earlier stage whose task file is still present | `closure` | `resume-closure` |
| Journal before checklist whose task file is already gone, or an unknown stage | `closure` | `resolve-orphan` |
| Missing, cross-brief, unsuccessful, or cyclic `blockedBy` | `dependency` | `reconcile-dependency` |
| Checklist drift for a brief that exists | `checklist` | `rebuild-checklist` |
| `brief_session` with no session brief | `checklist` | `resolve-orphan` |

A matching closure owns the worktree story, so a tree removed during close is not also a worktree finding. If the saved binding no longer matches the worktree record, the closure summary says `task_close` will refuse until they match.

### Avoid misclassifying live work

The consistent fixture keeps a queued task, a running task, a blocked task, a needs-decision task, an in-review task, and a done task that has not been closed. It includes a pending blocker, a blocker satisfied by `status: done`, an unfinished run whose report was claimed but not written, a finished run whose report is present, a standards report, a matching worktree, an open checklist, a closed ledger line for an archived task, a cleanup journal with no task file, and a finished run left behind for that archive. `findings` is empty.

An unfinished run is not a missing report. A finish timestamp alone, including outcome `interrupted` without `reportWritten` or `result`, is not a missing report. A closure journal whose key is not the current task generation is ignored. A checked-off line is not drift while the journal is at checklist, even if the task file still says `running`. While `tasks/<id>.md.lock` exists, every finding for that id is omitted, including an in-progress close.

## Commands and results

- `node --test test/project-reconcile.test.mjs` — 9 passed
- `npm test` — 594 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale, so `npm run render` was not required
- `python3 -m mkdocs build --strict` from `docs-site` — passed
- `git diff --check` — passed

## Concerns

A `tasks/<id>.md.lock` directory hides every finding for that id. A close that still holds the lock is not reported, which is required. A lock left by a crash hides an interrupted close, a drifted checklist, and a missing report for that id until the directory is removed. Troubleshooting already says to confirm that no writer is running before removing the lock. The comparison cannot tell a live lock from a stale one: both are empty directories.

A missing claimed report and a leftover report file both use `resolve-orphan`. COS-036 has no separate report repair. The summary says whether to restore the file or remove it.

If the task file is already gone and the journal is still `validated`, `archive`, `worktree`, or `wiki`, `task_close` throws. The finding is `resolve-orphan`, not `resume-closure`.

A child-session index that points at a different run can produce two `run` findings: one from the bound run, and one from the stale index.
