# COS-002 — Atomic persistence

Status: Complete · P0 · M

Depends on: COS-001

## Scope and approach

Replace via sibling temporary files. Start in `src/store`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Replace via sibling temporary files
- [x] Preserve old contents on failure
- [x] Clean up temporary files and test concurrent readers

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-001 complete. Direct writes truncate live records. Stage complete contents beside the destination and rename after closing, preserving modes and cleaning up failures.

Interrupted direct write left “part” instead of “old”. Migrated task Markdown, session briefs and body replacements, and JSON saves. Tested interrupted staging, rename failure, cleanup, permission bits and eight simultaneous readers. Render, 504 tests, typecheck, render check, strict docs build and diff check passed. No blockers. Atomicity is per file; abrupt process termination can leave an unpublished temporary file.
