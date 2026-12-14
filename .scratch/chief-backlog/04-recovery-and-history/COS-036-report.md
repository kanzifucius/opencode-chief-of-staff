# COS-036 report

Status: DONE_WITH_CONCERNS

Suggested commit subject: `feat(commands): add /chief-recover for targeted recovery`

## Files changed

- `src/store/recover.ts` — `recoverProject`. Applies the five `reconcileProject` remedies and does not choose the next task.
- `src/tools/recover.ts` — `/chief-recover` reply. Parses the action and optional task id, calls `task_close` for closure resume, and summarises each line.
- `src/plugin/commands.ts` — registers `/chief-recover` immediately after `/chief-resume` when `features.init` is on
- `test/chief-recover.test.mjs` — consistent project, checklist, closure, held lock, close-owned worktree, worktree preservation, dependencies, orphans, a targeted action that does not resume a close, and the slash command
- `test/chief-close.test.mjs`, `test/chief-init-setup.test.mjs`, `test/pattern.test.mjs` — command lists include `chief-recover`
- `docs-site/docs/reference/commands.md` — command row and short-reply list
- `docs-site/docs/reference/tools.md` — Chief recover section, and the doctor remedies sentence now points at `/chief-recover`
- `docs-site/docs/guides/architecture.md` — command diagram and the recover paragraph
- `docs-site/docs/guides/how-a-task-flows.md` — an interrupted journal can be resumed with `/chief-recover closure`
- `docs-site/docs/reference/configuration.md` — recover applies the remedies and summarises each write
- `docs-site/docs/reference/troubleshooting.md` — `/chief-recover closure` calls `task_close`; a bare `/chief-recover` also runs the other four actions
- `.scratch/chief-backlog/04-recovery-and-history/COS-036-recovery-operations.md` — criteria ticked, status Complete
- `.scratch/chief-backlog/PROGRESS.md` — COS-036 ticked

COS-034 and COS-035 working-tree changes were left in place. `package.json` was not version-bumped. No prompt or README template changed, so no generated file was stale and `npm run render` was not required. No commit and no push. `reconcileProject` and `recommendContinuation` were not rewritten.

## Public function

Later tickets should call `recoverProject(store, request?, resumeClose?)` from `src/store/recover.ts`.

- Omit `request.action` to run every action. Pass `worktree`, `closure`, `dependency`, `checklist`, or `orphan` to run one.
- Pass `request.task` to limit the pass to findings for that task id.
- `resumeClose` resumes one interrupted close. `/chief-recover` passes `task_close`. Without it, a closure finding is skipped and nothing is restaged.
- The result is a `RecoveryReport`: `changes`, `remaining`, and `consistent`. Each change is `applied`, `unchanged`, or `skipped`, with a summary.
- The function reads `reconcileProject` before the writes and again afterwards. It does not call `recommendContinuation`.

`/chief-recover` is the text form. `/chief-doctor` and `/chief-resume` stay read-only. `/chief recover` is not a dispatcher alias.

## How each acceptance criterion is met

### Offer targeted checklist rebuild, closure resume, worktree reassociation, orphan resolution, and dependency reconciliation

`/chief-recover` is registered in the init-gated command block, after `/chief-resume`. With no argument the pass runs worktree, closure, dependency, checklist, then orphan. An action name or a remedy name (`rebuild-checklist`, `resume-closure`, `reassociate-worktree`, `resolve-orphan`, `reconcile-dependency`) selects one action. A second token limits that action to one task id. Flags and extra tokens are refused before any read.

| Action | What it uses | What it writes |
| --- | --- | --- |
| Checklist | `syncSessionChecklist` | The checklist block only. Goal, scope, decisions, and other text outside the markers stay. A closed ledger line whose task file is gone stays. |
| Closure | Injected `task_close` | Whatever that close already writes. A refusal leaves the journal and the task file, and the summary includes the refusal. |
| Worktree | Task and worktree records | Points the task and the record at the directory that is on disk, moves a misnamed record onto the task id, or records an existing directory as adopted (`created: false`). |
| Dependency | `resolveDependencies`, `blockedByCycle`, `upsertTask` | Drops a `blockedBy` edge only when that blocker is already completed on another brief. |
| Orphan | Run, session index, worktree, and closure files | Removes a pointer whose target is already gone. |

A misnamed worktree record is not moved while an interrupted close still owns that task. Moving it onto the task id would change the binding `task_close` compares, and the close would refuse. The record is also left in place when the task file is already gone, so a second pass does not move it after the close has deleted the task. The directory stays.

### Test idempotency and preservation of work

`test/chief-recover.test.mjs` plants representative fixtures and compares file bytes before and after a second pass. A second pass has no `applied` outcome, and the home snapshot matches.

Preserved on purpose:

- Hand-written brief text, the goal, decisions, and closed ledger lines
- A refused close (the task is not done) and its journal
- A task hidden by `tasks/<id>.md.lock`
- Both directories when the task and the record name different paths that both exist
- A shared worktree path
- A branch or repo disagreement, without reading the checkout
- A dependency cycle, a missing blocker, and a cancelled, abandoned, or superseded blocker
- The completed task on the other brief
- Invalid JSON runs and history, report files, an unreadable closure stage, and a `brief_session` with no brief
- A worktree directory that is still on disk, including one recorded as adopted
- A misnamed worktree record and its `KEEP.txt` while a close owns the task, and again after that close has removed the task file

Closure resume does delete the resumed task's own artefacts and writes the terminal archive. That is the existing `task_close` behaviour. The fixture checks the archive (`cancelled` / `Stopped`), the kept brief, and the other task's bytes.

### Summarise each action

Every change has a one-line summary. The reply groups them as Worktree, Closure, Dependency, Checklist, and Orphan. An empty action says what was not found (`No checklist to rebuild`, and the same shape for the other four). A full pass with nothing applied and nothing skipped starts `Nothing to recover.` Otherwise the lead counts applied, left in place, and already settled. The footer is `Project is consistent.` or the remaining finding count, with a pointer to `/chief-doctor` and the statement that this pass made no further changes.

## Commands and results

- `node --test test/chief-recover.test.mjs` — 10 passed
- `npm test` — 617 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale
- `python3 -m mkdocs build --strict` from `docs-site` — passed
- `git diff --check` — passed

`npm test` was run outside the sandbox. No commit and no push.

## Concerns

`recommendContinuation` is not called. `/chief-recover` does not start, continue, or review the next task. That plan stays read-only behind `/chief-resume`.

Several findings stay after a successful pass, by design: a dependency cycle, a missing or unsuccessful blocker, a shared worktree path, two live directories, a branch or repo disagreement, a report, unreadable JSON, an unrecognised closure stage, a `brief_session` with no brief, and a worktree directory that is still on disk. The summary says each one was left in place.

A recovered worktree record for an existing directory is adopted (`created: false`). A later `task_close` leaves that directory.

A misnamed worktree record that belongs to an interrupted close is not moved. After that close succeeds, the JSON and the directory remain, and a later `/chief-doctor` still lists the misnamed file. Moving it afterwards would be a second write, so the second pass skips it too.

A `tasks/<id>.md.lock` directory hides that id from `reconcileProject`, so `/chief-recover` can report nothing to resume while an interrupted close exists. The lock is not deleted.

`parseTask` accepts almost any task markdown. A corrupt-looking `.md` file is a live task, not an unreadable orphan. Only JSON that fails to parse is kept as an unreadable record.
