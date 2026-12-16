---
session: <session-key-or-slug>
slug: <optional-durable-slug>
sessions: <opencode-session-id>[, <another-session-id>]
title: <short session outcome>
status: open
updated: <iso>
---

# <title>
Goal: the shared outcome and why it matters.
Pointers: files, issues and wiki pages to read. Paths, not pasted content.
Ruled out: what was tried or decided against.
Scope: what may change across this session; what must not.
Done when: optional session-level checks for when the *chat* is finished (not a substitute for per-task verify).

## Terms
Name: definition the session settled.

## Decisions
D1: <question>. <answer>. <yyyy-mm-dd>.

## Tasks
<!-- chief:tasks:begin -->
- [ ] `task-id` — Short task title
  Done when: `npm test -- something`
  AC: WHEN … the system SHALL …
  Seams: optional test boundary, under AC
<!-- chief:tasks:end -->

The checklist between the markers is generated from task records (Done when / AC live on the task record); edit Goal / Scope, `## Decisions`, and other hand-written sections outside the markers only. Record each settled decision with `session_decide`. Call `session_decide` with `grill: confirmed` or `grill: skipped` to mark the grill.
Call `session_start` (optional `slug`) once, then `task_open` to append tasks. When `features.workflow` is `full`, `task_open` waits until `session_decide` marks this session `confirmed` or `skipped`. When `features.spec` is on and the session will have more than one task, `spec_write` records the spec and this session gains `Spec: <path>` before the second `task_open`. `ticket_draft` stores the proposed split under `## Tickets`. `ticket_approve` marks that list accepted. A later `task_open` must match the approved title and edges. A new chief chat resumes the same session with `session_start` with the same slug (or `resume: true`) so the transcript can reset without losing the checklist.
