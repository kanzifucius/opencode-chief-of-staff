# COS-065 — OpenCode integration tests

Status: Complete · P1 · L

Depends on: COS-062

## Scope and approach

Exercise packaged plugin registration agents tools sessions worktrees and feasible TUI against real supported runtime. Start in `src/index.ts`, `src/tui.ts`, `test`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Exercise packaged plugin registration agents tools sessions worktrees and feasible TUI against real supported runtime
- [x] Document versions
- [x] Avoid paid calls in ordinary CI

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-062 complete. The SDK stub cannot prove package loading. Use a private V2 server and temporary Git fixtures without sending prompts.

Passed `node test/integration/opencode.mjs` on OpenCode 2.5.1, Node 22.22.3, SDK 2.4.5. Real package activation, agent and tool registries, session move and zero cost verified in both locations. Headless server confirms TUI discovery only; interactive checks require a terminal client. See test/integration/README.md. Render, 547 stub-suite tests, typecheck, render check and diff whitespace check passed. No docs-site changes.
