---
session: <session-key-or-slug>
slug: <optional-durable-slug>
sessions: <opencode-session-id>[, <another-session-id>]
title: <short session outcome>
status: open
updated: <iso>
---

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

This file is the whole session: the front matter is the small session record, the sections are the spec, and the checklist between the markers is generated from task records (Done when / AC live on the task record). Edit the sections outside the markers only. Record each settled decision with `session_decide`; call it with `grill: confirmed` or `grill: skipped` to mark the grill.
Call `session_start` (optional `slug`, `problem`, `solution`) once, then `task_open` to append tasks. When `features.workflow` is `full`, `task_open` waits until `session_decide` marks this session `confirmed` or `skipped`, and a second task waits for `spec_write` (a spec with a seam under Testing decisions). `ticket_draft` stores the proposed split under `## Tickets` (what to build, blocked by, acceptance criteria, status); `ticket_approve` marks it accepted and opens every ticket as a task with its blockers wired. A new chief chat resumes the same session with `session_start` and the same slug (or `resume: true`), so the transcript can reset without losing the checklist.
