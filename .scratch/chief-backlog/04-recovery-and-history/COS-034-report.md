# COS-034 report

Status: DONE_WITH_CONCERNS

Suggested commit subject: `feat(commands): add /chief-doctor grouped by urgency`

## Files changed

- `src/tools/doctor.ts` — read-only `/chief-doctor` reply. Calls `reconcileProject` and groups findings by urgency.
- `src/plugin/commands.ts` — registers `/chief-doctor` beside `/chief-history` when `features.init` is on
- `test/chief-doctor.test.mjs` — healthy live work, mixed remedies, empty groups, refused repair arguments, held lock, and a read-only command fixture
- `test/chief-close.test.mjs`, `test/chief-init-setup.test.mjs`, `test/pattern.test.mjs` — command lists include `chief-doctor`
- `docs-site/docs/reference/commands.md` — command row, registration sentence, and short-reply list
- `docs-site/docs/reference/tools.md` — Chief doctor section
- `docs-site/docs/reference/troubleshooting.md` — doctor prints the interrupted close and can look consistent while a lock is held
- `docs-site/docs/guides/architecture.md` — command diagram and the reconciliation paragraph
- `.scratch/chief-backlog/04-recovery-and-history/COS-034-chief-doctor.md` — criteria ticked, status Complete
- `.scratch/chief-backlog/PROGRESS.md` — COS-034 ticked

COS-030, COS-031, COS-032, and COS-033 working-tree changes were left in place. `package.json` was not version-bumped. No generated file was stale, so `npm run render` was not required. No commit and no push. No repair command was added.

## How each acceptance criterion is met

### Add /chief-doctor grouped by urgency

The command is registered in the same init-gated block as `/chief-check` and `/chief-history`. `src/index.ts` already loads that block. With no arguments it calls `reconcileProject(store)` from `src/store/reconcile.ts` and does not compare records itself.

Findings are grouped, and empty groups are omitted:

| Urgency | Remedies, in reply order |
| --- | --- |
| Now | `resume-closure` |
| Soon | `reassociate-worktree`, then `reconcile-dependency`, then `rebuild-checklist` |
| Later | `resolve-orphan` |

Inside one remedy, lines keep the order `reconcileProject` already returns. Each line is that finding's summary. `/chief doctor` is not a dispatcher alias. An unknown `/chief` subcommand still names close, close-brief, and init.

### Show concise healthy result or recovery actions

A project with no findings replies `Project is consistent. No recovery actions.` The fixture covers an empty store and live work: a queued task, a pending `blockedBy` edge, a running task whose worktree matches and is on disk, an unfinished run whose report is claimed but not written, a done task, and a matching checklist.

Otherwise the reply is `N recovery actions. Nothing was changed.` followed by the groups that have lines. The mixed fixture produces one interrupted close, one worktree path mismatch, a two-task `blockedBy` cycle, one drifted checklist title, one leftover report, and one run with no task id. The bullets equal the summaries from `reconcileProject`, under Now, Soon, and Later. A single orphan renders only Later.

### Default to read-only

The command does not call `save`, `upsertTask`, or checklist sync. Any non-blank argument, including `--fix` and a task id, is refused with the usage line before `reconcileProject` runs. The refusal says the command takes no arguments and does not change files. The live fixture, the mixed fixture, the held-lock fixture, and the slash-command fixture snapshot the home directory before and after and require the files to be unchanged. A thrown read is reported as `Doctor failed: …`. Recovery mutations stay with COS-036.

## Commands and results

- `node --test test/chief-doctor.test.mjs` — 6 passed
- `npm test` — 600 passed, 0 failed
- `npm run typecheck` — passed
- `node scripts/render.mjs --check` — passed; no generated file was stale
- `python3 -m mkdocs build --strict` from `docs-site` — passed
- `git diff --check` — passed

The first `npm test` inside the sandbox failed while `git init` created hook directories (`Operation not permitted`). The same suite outside the sandbox passed. That failure is not a product regression.

## Concerns

A `tasks/<id>.md.lock` directory hides every finding for that id. A close that still holds the lock is not reported, which matches `reconcileProject`. A lock left by a crash hides an interrupted close until the directory is removed, and `/chief-doctor` then says the project is consistent. Troubleshooting says so. The command does not warn on every lock: a live close and a crashed close are both empty directories, and a warning would fire during a normal close.

Every `resolve-orphan` finding is Later. That includes an unreadable task file and a missing claimed report, as well as a leftover report or run. The summary still says whether to restore the file or remove it. The group follows the remedy so COS-036 can dispatch one action without a second classification.
