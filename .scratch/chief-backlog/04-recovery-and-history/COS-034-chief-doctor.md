# COS-034 — Chief doctor

Status: Complete · P1 · M

Depends on: COS-033

## Scope and approach

Add /chief-doctor grouped by urgency. Start in `src/index.ts`, `src/tools`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Add /chief-doctor grouped by urgency
- [x] Show concise healthy result or recovery actions
- [x] Default to read-only

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-033 is complete in the working tree. `reconcileProject(store)` in `src/store/reconcile.ts` already compares runs, tasks, worktrees, reports, closures, dependencies, and checklists, and it does not write. `/chief-check` and `/chief-history` register from `src/plugin/commands.ts` when `features.init` is on, which `src/index.ts` loads. There was no doctor command. `/chief doctor` is not a dispatcher alias.

`/chief-doctor` calls `reconcileProject` and does not compare records itself. A consistent project is one line: `Project is consistent. No recovery actions.` Findings are grouped Now (`resume-closure`), Soon (`reassociate-worktree`, then `reconcile-dependency`, then `rebuild-checklist`), then Later (`resolve-orphan`). Empty groups are omitted. Lines keep each finding summary. The action reply starts `N recovery actions. Nothing was changed.` Extra arguments, including a repair-shaped flag, are refused before the comparison. The command does not write, delete, or repair. Recovery mutations stay with COS-036. `/chief doctor` is not a dispatcher alias.

Checks: `node --test test/chief-doctor.test.mjs` 6 passed; `npm test` 600 passed, 0 failed; `npm run typecheck` passed; `node scripts/render.mjs --check` passed (no generated file was stale); `python3 -m mkdocs build --strict` from `docs-site` passed; `git diff --check` passed. The first `npm test` inside the sandbox failed on `git init` hook directories (`Operation not permitted`); the same suite outside the sandbox passed. No commit and no push. `package.json` was not version-bumped. Earlier working-tree changes were left in place.

A held `tasks/<id>.md.lock` still hides that id, so a crash lock can make `/chief-doctor` report a consistent project. A live close uses the same empty directory, so the command does not warn on every lock. Every `resolve-orphan` finding is Later, including an unreadable task file; the summary still says whether to restore or remove it. See the report.
