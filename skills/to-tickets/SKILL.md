---
name: to-tickets
description: Break the session spec into small vertical tickets and open them as tasks by calling the chief-of-staff `ticket_draft` and `ticket_approve` tools. Use after `spec_write`.
---

<!-- chief-of-staff: starter skill copied by /chief-init. /chief-init never overwrites it, so edit it freely. -->

# To tickets

Split the spec into tickets, check the split with the user, then let `ticket_approve` open each ticket as a task with its blockers wired.

## Steps

1. Read the session spec. Make sure `spec_write` has run.
2. Cut vertical slices. Each ticket delivers one thin, working path through every layer it touches, and can be built and checked on its own. Avoid a ticket that is only "the database layer" or "the UI".
3. Call `ticket_draft` once with every ticket:
   - `title`: short; it becomes the task title.
   - `whatToBuild`: the behaviour the slice delivers, in one or two lines.
   - `ac`: acceptance criteria, `WHEN … the system SHALL …`.
   - `doneWhen`: a runnable check such as `npm test`.
   - `blockedBy`: the ids (`01-slug`) or titles of tickets that must be done first. Leave it empty when nothing blocks the ticket.
4. Show the user the list: order, size, blockers. Ask whether the split is right and whether any ticket should merge or divide. Redraft with `ticket_draft` until they agree.
5. Call `ticket_approve`. It opens every ticket as a task. A task does not start until its blockers are done.

## Rules

- Nothing is opened until `ticket_approve`. A redraft before approval is free.
- Do not call `task_open` for a ticket; `ticket_approve` does it.
- Tickets with no blockers can run in parallel. Say so when you report back.
