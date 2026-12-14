# COS-031 — Task history command

Status: Complete · P2 · S

Depends on: COS-030

## Scope and approach

Add /chief-history for active and archived tasks. Start in `src/index.ts`, `src/tools`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Add /chief-history for active and archived tasks
- [x] Distinguish attempts chronologically
- [x] Filter or limit long histories

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-030 is complete and was left in place. `workflowEvents` lists timestamped events. `listTaskHistory` lists terminal archives. `/chief-check` is registered from `src/plugin/commands.ts`, which `src/index.ts` loads, and only when `features.init` is on. There was no history command.

`/chief-history` follows that registration. `src/tools/history.ts` reads the active task file, terminal archives and workflow events, and does not write. An attempt is one archive in `closedAt` order. The active file is a further attempt only when its generation key is not already that archive; a file left behind after a recorded archive stays one attempt. Events stay in timestamp order. A close event written just after `closedAt` stays on the archive it records. Each delegated run is labelled the first time it appears in an attempt.

The reply keeps the latest 20 events and the latest 20 attempt sections. `limit <number>` or `limit all`, `kind lifecycle|routing|review`, `attempt <number>` and `since <date-or-time>` shorten it. A missing task, a bad option, or an attempt number past the end is refused with the usage line.

Final checks: 574 tests, typecheck, generated-file check and strict MkDocs build passed. No render was required. No commit. `package.json` was not changed.
