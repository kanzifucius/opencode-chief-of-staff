# COS-025 — Review findings

Status: Complete · P1 · M

Depends on: COS-023

## Scope and approach

Track stable IDs severity category location description and resolution. Start in `src/policy/review.ts`. Verify the current behaviour before changing it.

## Acceptance criteria

- [x] Track stable IDs severity category location description and resolution
- [x] Block unresolved mandatory findings
- [x] Record reasons for exceptions

## Verification and handoff

- [x] Exercise the criteria above with representative fixtures.
- [x] Complete the [shared checks](../AGENT-PROMPT.md) and update [progress](../PROGRESS.md).

## Implementation notes

COS-023/024 complete. Review issues affect verdicts but only aggregate triage survives. Persist per-run issues under the task lock and gate delivery independently of verdicts.

Run-numbered findings survive parallel reviews, replay and archival. Individual fixes and reasoned exceptions are separate from triage and verdicts. Mandatory items block completion and delivery. Restored missing-axis guidance after the first suite run. Final checks: render, 556/556 tests, typecheck, render check, strict docs and diff check passed. No blockers.
