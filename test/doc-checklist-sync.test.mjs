// Generated ## Tasks checklist from task records (single source of truth).
import { deleteTaskRows } from "../src/store/tasks.ts"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import {
  applyTasksBlock,
  loadSessionDoc,
  syncSessionChecklist,
  TASKS_BEGIN,
  TASKS_END,
  tasksOf,
} from "../src/store/sessions.ts"
import { openStore } from "../src/store/paths.ts"
import { loadTask, upsertTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

test("task_open stores doneWhen on the task and regenerates a marked checklist", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Sync sprint", session: "ses_sync" })
  await h.open({
    title: "Authoritative",
    task: "auth-task",
    session: "ses_sync",
    doneWhen: "`npm test -- auth`",
    ac: "WHEN opened, the checklist SHALL match the task.",
  })
  const taskText = await h.taskFile("auth-task")
  assert.match(taskText, /^done_when: `npm test -- auth`$/m)
  assert.match(taskText, /^ac: WHEN opened/m)

  const docText = await readFile(await h.located("sessions/ses_sync.md"), "utf8")
  assert.match(docText, new RegExp(TASKS_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(docText, new RegExp(TASKS_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(docText, /- \[ \] `auth-task` — Authoritative/)
  assert.match(docText, /Done when: `npm test -- auth`/)
})

test("hand-edited checklist is overwritten on sync; notes outside the block are kept", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Hand edit", session: "ses_hand" })
  await h.open({
    title: "Real task",
    task: "real-task",
    session: "ses_hand",
    doneWhen: "`true`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  const path = store.file("sessions", "ses_hand", "spec.md")
  let raw = await readFile(path, "utf8")
  raw = raw
    .replace(/^## Problem$/m, "## Problem\nkeep me")
    .replace(
      new RegExp(`${TASKS_BEGIN}[\\s\\S]*?${TASKS_END}`),
      `${TASKS_BEGIN}\n- [ ] \`fake-task\` — Hand forged\n  Done when: \`false\`\n${TASKS_END}`,
    )
  raw += "\n## Notes\nDo not lose this chief note.\n"
  await h.putState("sessions/ses_hand.md", raw)

  await syncSessionChecklist(store, "ses_hand")
  const next = await readFile(path, "utf8")
  assert.match(next, /^## Problem\nkeep me$/m)
  assert.match(next, /## Notes\nDo not lose this chief note\./)
  assert.match(next, /- \[ \] `real-task` — Real task/)
  assert.doesNotMatch(next, /fake-task/)
})

test("task closed without doc update is repaired by session_start / sync", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Drift close", session: "ses_drift" })
  await h.open({
    title: "Will close",
    task: "will-close",
    session: "ses_drift",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  // Simulate a close that deleted the task but left the checklist open (pre-SSOT drift).
  await h.putState(
    "sessions/ses_drift.md",
    (await readFile(await h.located("sessions/ses_drift.md"), "utf8")).replace(
      "- [ ] `will-close`",
      "- [ ] `will-close`",
    ),
  )
  const { rm } = await import("node:fs/promises")
  deleteTaskRows(store, "will-close")
  await rm(store.file("sessions", "ses_drift", "tasks", "will-close.md"), { force: true })

  await h.sessionStart({ session: "ses_drift" })
  const doc = await loadSessionDoc(store, "ses_drift")
  assert.ok(doc)
  assert.equal(doc.tasks.some((entry) => entry.id === "will-close" && entry.open), false)
})

test("missing bound task is added to the checklist on sync", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Missing", session: "ses_miss" })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "orphan-bound", {
    title: "Orphan bound",
    status: "queued",
    sessionKey: "ses_miss",
    doneWhen: "`npm test`",
  })
  // upsertTask syncs via hook; assert the checklist gained the task.
  const doc = await loadSessionDoc(store, "ses_miss")
  assert.ok(doc?.tasks.some((entry) => entry.id === "orphan-bound" && entry.open))
  assert.match(await readFile(await h.located("sessions/ses_miss.md"), "utf8"), /orphan-bound/)
})

test("an unmarked ## Tasks section is replaced by the generated block and free text is preserved", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Legacy", session: "ses_legacy" })
  await h.open({
    title: "Legacy task",
    task: "leg-task",
    session: "ses_legacy",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  // Strip markers to simulate a pre-SSOT doc, keep a Notes section.
  const unmarked = `---
session: ses_legacy
sessions: ses_legacy
title: Legacy
status: open
updated: 2026-01-01T00:00:00.000Z
---

# Legacy

## Problem
preserve goal

## Solution
preserve scope

## Tasks
- [ ] \`leg-task\` — stale title
  Done when: \`stale\`
- [x] \`already-done\` — Finished earlier
  status: done

## Notes
Chief scratch that must survive.
`
  await h.putState("sessions/ses_legacy.md", unmarked)
  await syncSessionChecklist(store, "ses_legacy")

  const next = await readFile(await h.located("sessions/ses_legacy.md"), "utf8")
  assert.match(next, /chief:tasks:begin/)
  assert.match(next, /chief:tasks:end/)
  assert.match(next, /^## Problem\npreserve goal$/m)
  assert.match(next, /## Notes\nChief scratch that must survive\./)
  assert.match(next, /- \[ \] `leg-task` — Legacy task/)
  assert.match(next, /Done when: `npm test`/)
  assert.match(next, /- \[x\] `already-done` — Finished earlier/)

  const task = await loadTask(store, "leg-task")
  assert.equal(task?.doneWhen, "`npm test`")
})

test("checklist regeneration leaves ## Decisions in place", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Keep decisions", session: "ses_keep" })
  await h.sessionDecide({
    session: "ses_keep",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  await h.open({
    title: "After decision",
    task: "after-decision",
    session: "ses_keep",
    doneWhen: "`npm test`",
    ac: "WHEN opened, the checklist SHALL keep decisions.",
  })
  const store = openStore(h.home, h.stateDir)
  await syncSessionChecklist(store, "ses_keep")
  const text = await readFile(await h.located("sessions/ses_keep.md"), "utf8")
  assert.match(text, /^## Decisions$/m)
  assert.match(text, /^D1: Which store holds invoices\. SQLite\. 2026-12-12\.$/m)
  assert.match(text, /- \[ \] `after-decision` — After decision/)
})

test("twenty-task checklist sync stays within the current budget", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Budget", session: "ses_budget" })
  for (let i = 1; i <= 20; i++) {
    await h.open({
      title: `Budget ${i}`,
      task: `budget-${String(i).padStart(2, "0")}`,
      session: "ses_budget",
      doneWhen: "`npm test`",
      ac: "WHEN done, the system SHALL pass.",
    })
  }
  const store = openStore(h.home, h.stateDir)
  const start = performance.now()
  await syncSessionChecklist(store, "ses_budget")
  const elapsed = performance.now() - start
  assert.ok(elapsed < 200, `20-task sync took ${elapsed.toFixed(1)}ms`)
})

test("applyTasksBlock preserves content outside the generated markers", () => {
  const body = `# Sprint
Problem: g
## Notes
keep

## Tasks
${TASKS_BEGIN}
- [ ] \`a\` — A
${TASKS_END}

## Epilogue
tail
`
  const { body: next } = applyTasksBlock(body, [
    { id: "b", title: "B", open: true, doneWhen: "`t`" },
  ])
  assert.match(next, /## Notes\nkeep/)
  assert.match(next, /## Epilogue\ntail/)
  assert.match(next, /- \[ \] `b` — B/)
  assert.doesNotMatch(next, /`a`/)
  assert.deepEqual(tasksOf(next).map((t) => t.id), ["b"])
})
