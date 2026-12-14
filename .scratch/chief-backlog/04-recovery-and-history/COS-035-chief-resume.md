# COS-035 — Chief resume

Status: Complete · P1 · L

Depends on: COS-033, COS-034

## Scope and approach

Reconstruct goal completed and interrupted attempts decisions and ready work across sessions. Start in `src/store/session-tools.ts`, `src/index.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Reconstruct goal completed and interrupted attempts decisions and ready work across sessions
- [x] Recommend continuation without repeating completed work

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-033 and COS-034 are complete in the working tree. `resumeSessionBrief` in `src/store/session-tools.ts` attaches this OpenCode chat to an open brief. It does not reconstruct the goal, attempts, decisions, or ready work. `/chief-doctor`, `/chief-history`, and `/chief-explain` register from `src/plugin/commands.ts` when `features.init` is on, which `src/index.ts` loads. There was no resume command. `/chief resume` is not a dispatcher alias.

`recommendContinuation(store, focus?)` in `src/store/resume.ts` is the function later tickets should call. It reads session briefs, `listTaskHistory`, `workflowEvents`, and `reconcileProject`. It does not attach a chat, write, or apply a remedy. `/chief-resume` renders that plan. With no argument it covers every open brief, then work with no session brief. A file key, slug, or attached chat selects one brief, including a closed brief. The first line names what to continue and which completed or closed attempts not to repeat. An interrupted close is recommended as resuming that close. Recovery mutations stay with COS-036.

Checks: `node --test test/chief-resume.test.mjs` 7 passed; `npm test` 607 passed, 0 failed; `npm run typecheck` passed; `node scripts/render.mjs --check` passed (no generated file was stale); `python3 -m mkdocs build --strict` from `docs-site` passed; `git diff --check` passed. No commit and no push. `package.json` was not version-bumped. Earlier working-tree changes were left in place.

A held `tasks/<id>.md.lock` hides that id from `reconcileProject`, so an interrupted close can be described as in-flight work until the lock is removed. The live file is matched to an archive by content revision, because `listTaskHistory` does not return the generation key. See the report.
