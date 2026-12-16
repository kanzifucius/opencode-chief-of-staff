---
name: to-spec
description: Turn a finished grill into the session spec by calling the chief-of-staff `spec_write` tool. Use after the grill is confirmed or skipped and before breaking the work into tickets.
---

<!-- chief-of-staff: starter skill copied by /chief-init. /chief-init never overwrites it, so edit it freely. -->

# To spec

Write down what the grill settled so the tickets, the workers and the reviewers all read the same document. Do not interview the user again; use what is already in the session.

## Steps

1. Read the session document (`.chief/sessions/<key>/spec.md`): its Problem, Solution, Decisions and Terms. Check the codebase only for facts you still need, and use scout `[lookup]` for repos outside this one.
2. Look for the seams. A seam is a public boundary a test can observe without reaching into internals. Prefer a few deep modules with a small interface over many shallow ones.
3. Call `spec_write` with:
   - `problem`: the outcome and why it matters.
   - `solution`: what may change, and what must not.
   - `implementation`: the decisions that shape the work (modules, data, interfaces), with no file-by-file steps.
   - `testing`: how the behaviour is checked, written as what a test observes.
   - `seams`: at least one seam, because `ticket_approve` and a second `task_open` refuse without it.
   - `outOfScope`: what this work will not do.
4. Show the user a short summary of the spec and ask them to correct it before you go on to tickets.

## Rules

- Record a settled choice with `session_decide`, not only in the spec text.
- Leave the Decisions section and the generated task checklist alone; `spec_write` edits the other sections in place.
- A single known fix does not need a spec. Open it with `task_open` and stop.
