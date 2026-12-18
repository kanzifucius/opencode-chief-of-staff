# <title>

## Problem
The shared outcome and why it matters. One or two sentences; the worker and reviewer read this.

## Solution
What may change across this session and what must not.

## Decisions
D1: <question>. <answer>. <yyyy-mm-dd>.

## Implementation decisions
Written by `spec_write` (needed before a second task when `features.workflow` is `full`).

## Testing decisions
Seam: <test boundary>

## Out of scope
What this session will not do.

## Terms
Name: definition the session settled.

## Tasks
<!-- chief:tasks:begin -->
- [ ] `task-id` — Short task title
  Done when: `npm test -- something`
  AC: WHEN … the system SHALL …
  Seams: optional test boundary, under AC
<!-- chief:tasks:end -->

This file is a readable view. Session state (grill mark, status, chat ids, ticket draft, spec gate) lives in `chief.sqlite`; the checklist between the markers is generated from task records. Edit only sections outside the markers.
- Settled decision: `session_decide`; `grill: confirmed` or `skipped` finishes the grill.
- Tasks: `session_start` once, then `task_open`. With `features.workflow` `full`, `task_open` waits for the grill mark and a second task waits for `spec_write` with a seam.
- Tickets: `ticket_draft` stores the split under `## Tickets`; `ticket_approve` opens each as a task with blockers wired.
- Resume in a new chat: `session_start` with the same slug, or `resume: true`.
