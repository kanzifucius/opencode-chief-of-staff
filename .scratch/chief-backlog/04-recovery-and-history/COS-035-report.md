# COS-035 report

Status: DONE_WITH_CONCERNS

Suggested commit subject: `feat(commands): add /chief-resume for continuation`

## Files changed

- `src/store/resume.ts` — `recommendContinuation(store, focus?)`. Read-only reconstruction and the continuation plan.
- `src/tools/resume.ts` — `/chief-resume` reply. Renders the plan and refuses extra arguments.
- `src/plugin/commands.ts` — registers `/chief-resume` beside `/chief-doctor` when `features.init` is on
- `test/chief-resume.test.mjs` — empty project, cross-session reconstruction, submitted run, superseded attempt, interrupted close, held lock, dependency cycle, refused repair arguments, and a read-only command fixture
- `test/chief-close.test.mjs`, `test/chief-init-setup.test.mjs`, `test/pattern.test.mjs` — command lists include `chief-resume`
- `docs-site/docs/reference/commands.md` — command row, registration sentence, and short-reply list
- `docs-site/docs/reference/tools.md` — Chief resume section
- `docs-site/docs/guides/architecture.md` — command diagram and the resume paragraph
- `docs-site/docs/guides/how-a-task-flows.md` — a later chat can run `/chief-resume` without attaching
- `docs-site/docs/reference/configuration.md` — resume reads events, archives, and briefs and does not write
- `docs-site/docs/reference/troubleshooting.md` — resume does not perform the close, and a held lock can hide it
- `.scratch/chief-backlog/04-recovery-and-history/COS-035-chief-resume.md` — criteria ticked, status Complete
- `.scratch/chief-backlog/PROGRESS.md` — COS-035 ticked

COS-030, COS-031, COS-032, COS-033, and COS-034 working-tree changes were left in place. `package.json` was not version-bumped. No generated file was stale, so `npm run render` was not required. No commit and no push. `resumeSessionBrief` was not changed. No repair command was added.

## Public function

Later tickets should call `recommendContinuation(store, focus?)` from `src/store/resume.ts`.

- Omit `focus` to cover every open session brief, then tasks and archives that have no session brief.
- Pass a brief file key, slug, or attached OpenCode chat to cover that one brief, including a closed brief.
- The result is a `ContinuationPlan`: `sessions`, `continueWith`, `doNotRepeat`, `recovery`, and `recommendation`.
- `continueWith` actions are `resume-close`, `continue`, `start`, `review`, and `decide`.
- `recovery` is the `reconcileProject` finding count. The plan does not apply those remedies.

`/chief-resume` is the text form of that plan. COS-036 should perform the mutations. It should not treat this function as a write.

## How each acceptance criterion is met

### Reconstruct goal, completed and interrupted attempts, decisions, and ready work across sessions

`resumeSessionBrief` only attaches the current chat to an open brief. The new command does not call it. `src/index.ts` already loads the init-gated command block. `/chief-resume` is registered there. `/chief resume` is not a dispatcher alias.

With no argument the plan includes every open brief, sorted by file key, then a final section for work that has no session brief. A named focus uses `findSessionBrief`, so a file key, slug, or attached chat all select the same brief. A closed brief is included only when it is named. Each brief section lists the attached chats, so work that spans those chats is reconstructed once.

Each section shows:

| Part | Source |
| --- | --- |
| Goal | Session brief `Goal` line. Empty is `none recorded.` |
| Decisions | `brief_decide` lines, in number order |
| Completed | `listTaskHistory` archives with `terminal: completed`, or a live file that is still done. A live file whose content revision matches an archive stays one attempt. |
| Interrupted | On the live generation, a `started` workflow event with no later `submitted` or `finished` event. Also a live task that is `running` or `in-review` and has no finished run. An interrupted close is the `resume-closure` finding from `reconcileProject`. |
| Ready | A live task whose blockers are completed and which is not already interrupted. `resolveDependencies` decides that. |

Cancelled, abandoned, and superseded archives are a Closed group. They are not ready work. A task still waiting on a blocker is left out of Ready. Empty Completed, Interrupted, and Ready groups say `none`. A brief with only a goal and decisions is still shown.

The fixture covers two attached chats on one brief, a second open brief, a notes-only brief, a closed brief, an unbound queued task, and a completed archive whose `briefSession` matches no brief. The closed brief is absent until `/chief-resume old-sprint`.

### Recommend continuation without repeating completed work

The first line is the recommendation. Interrupted work comes first (`resume-close`, then a started run). Ready work follows: start a queued task, continue a blocked task or a running task whose latest run was submitted, continue a review, then resolve a needs-decision task. The same line names completed tasks and closed attempts after `Do not repeat`. The reply ends `Nothing was changed.`

A done task that is still the archived generation appears once under Completed and is not in `continueWith`. A superseded archive plus a new queued generation says to start the new generation and not to repeat the superseded attempt. A submitted run is Ready, not a second attempt. An interrupted close says `Resume the close for <id>` and does not say to start that task. A dependency cycle is not ready; the reply points at `/chief-doctor` and does not start either task.

When `reconcileProject` has findings, the reply adds `Recovery: N findings stay with /chief-doctor. This command does not change files.` The command does not call `save`, `upsertTask`, checklist sync, or `resumeSessionBrief`. Extra arguments, including `--fix`, are refused before any read. A missing brief is refused after the brief list and before task reads. A thrown read is reported as `Resume failed: …`.

## Commands and results

- `node --test test/chief-resume.test.mjs` — 7 passed
- `npm test` — 607 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale
- `python3 -m mkdocs build --strict` from `docs-site` — passed
- `git diff --check` — passed

`npm test` was run outside the sandbox. No commit and no push.

## Concerns

A `tasks/<id>.md.lock` directory hides every `reconcileProject` finding for that id. An interrupted close is then described as in-flight work (`Continue <id>`), not as `Resume the close`. A live close uses the same empty directory, so the command does not warn on every lock. Troubleshooting says to remove a lock only after confirming that no writer is running. The held-lock fixture covers this.

The live file is matched to an archive by the content revision from `taskGeneration`. `listTaskHistory` returns the archive record and not the generation filename. A live file whose bytes match an older archive is treated as that generation, which is the newest matching revision.

A task that is still waiting on a blocker is not listed. The reply reconstructs ready work, not the whole queue. A `resume-closure` finding that has neither a task file nor a terminal archive is only in the recovery count. After a normal archive that history record is present, and the close is named.
