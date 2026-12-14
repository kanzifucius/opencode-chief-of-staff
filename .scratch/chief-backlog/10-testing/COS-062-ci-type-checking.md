# COS-062 — CI type checking

Status: Complete · P1 · S

Depends on: None

## Scope and approach

Run npm run typecheck in normal PR CI. Start in `src/index.ts`, `src/hooks/idle.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Run npm run typecheck in normal PR CI
- [x] Resolve baseline errors
- [x] Replace unnecessary any at representative host boundaries using SDK or narrow interfaces

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

PR CI skips tsc. Install locked dependencies to establish the baseline, then add the gate and narrow host types.

`npm ci` restored the missing local compiler; baseline had no diagnostics. Added typecheck before tests and updated AGENTS.md. SDK context now types idle events; narrow tool arguments cover registration and narration. Render, 491 tests including host fixtures, typecheck and render check passed. Reviewed diff. No site changes or blockers.
