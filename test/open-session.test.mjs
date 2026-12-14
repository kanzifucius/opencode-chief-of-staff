// task_open binds to a session brief; dual-read prefers the checklist entry.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { resolveTaskBrief, loadSessionBrief } from "../src/store/sessions.ts"
import { renderTaskEntry, taskSliceText } from "../src/store/session-codec.ts"
import { loadTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

test("task_open without a session keeps the legacy path", async () => {
  const h = await fullHost()
  const out = await h.open({
    title: "Legacy open",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  assert.match(out, /Opened legacy-open/)
  assert.match(out, /do not write a legacy brief file/)
  const task = await h.taskFile("legacy-open")
  assert.doesNotMatch(task, /brief_session:/)
})

test("task_open requires doneWhen and ac", async () => {
  const h = await fullHost()
  await assert.rejects(
    () => h.open({ title: "Missing both" }),
    /task_open requires doneWhen in the accepted form/,
  )
  await assert.rejects(
    () => h.open({ title: "Missing ac", doneWhen: "`npm test`" }),
    /task_open requires ac/,
  )
  await assert.rejects(
    () => h.open({
      title: "Bad doneWhen",
      doneWhen: "true",
      ac: "WHEN x, the system SHALL y.",
    }),
    /doneWhen is not runnable\. Use the accepted form/,
  )
  const out = await h.open({
    title: "Complete open",
    task: "complete-open",
    doneWhen: "`npm test`",
    ac: "WHEN opened, the task SHALL record doneWhen and ac.",
  })
  assert.match(out, /Opened complete-open/)
  assert.match(await h.taskFile("complete-open"), /^done_when: `npm test`$/m)
  assert.match(await h.taskFile("complete-open"), /^ac: WHEN opened/m)
})

test("task_open strips a leading Done when prefix before storing", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Prefix sprint", session: "ses_prefix" })
  await h.open({
    title: "Prefixed check",
    task: "prefixed-check",
    session: "ses_prefix",
    doneWhen: "Done when: `npm test`",
    ac: "WHEN opened, the task SHALL keep one Done when prefix.",
  })
  assert.match(await h.taskFile("prefixed-check"), /^done_when: `npm test`$/m)
  const store = openStore(h.home, h.stateDir)
  const brief = await loadSessionBrief(store, "ses_prefix")
  assert.equal(brief?.tasks[0].doneWhen, "`npm test`")
  const checklist = await readFile(await h.located("sessions/ses_prefix.md"), "utf8")
  assert.match(checklist, /^  Done when: `npm test`$/m)
  assert.doesNotMatch(checklist, /Done when: Done when:/)
  const resolved = await resolveTaskBrief(store, "prefixed-check", "ses_prefix")
  assert.match(resolved?.text ?? "", /^Done when: `npm test`$/m)
  assert.doesNotMatch(resolved?.text ?? "", /Done when: Done when:/)
})

test("checklist and task slice keep one Done when prefix for an already prefixed value", () => {
  const entry = {
    id: "old-task",
    title: "Old",
    open: true,
    doneWhen: "Done when: `npm test`",
    ac: "WHEN x, the system SHALL y.",
  }
  const rendered = renderTaskEntry(entry)
  assert.match(rendered, /^  Done when: `npm test`$/m)
  assert.doesNotMatch(rendered, /Done when: Done when:/)
  const slice = taskSliceText(
    { title: "Sprint", goal: "g", scope: "s", decisions: [], tasks: [entry], body: "", session: "ses", sessions: ["ses"], status: "open", updated: "" },
    entry,
  )
  assert.match(slice, /^Done when: `npm test`$/m)
  assert.doesNotMatch(slice, /Done when: Done when:/)
})

test("task_open with a session requires brief_ensure then appends the checklist", async () => {
  const h = await fullHost()
  await assert.rejects(
    () => h.open({ title: "Needs brief", session: "ses_bind", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."}),
    /No session brief for ses_bind/,
  )
  await h.briefEnsure({ title: "Bind sprint", session: "ses_bind" })
  const out = await h.open({
    title: "Fix rounding",
    workItem: "billing",
    session: "ses_bind",
    doneWhen: "`npm test -- invoice`",
    ac: "WHEN amount has >2 decimals, the service SHALL round half-up to cents.",
  })
  assert.match(out, /Opened billing-fix-rounding on session brief ses_bind/)
  assert.match(await h.taskFile("billing-fix-rounding"), /^brief_session: ses_bind$/m)

  const store = openStore(h.home, h.stateDir)
  const brief = await loadSessionBrief(store, "ses_bind")
  assert.equal(brief?.tasks.length, 1)
  assert.equal(brief?.tasks[0].id, "billing-fix-rounding")
  assert.equal(brief?.tasks[0].doneWhen, "`npm test -- invoice`")
  assert.match(brief?.tasks[0].ac ?? "", /half-up/)

  await assert.rejects(
    () => h.tools.task_open.execute(
      { title: "Closed", session: "ses_closed" },
      { sessionID: "ses_closed" },
    ),
    /No session brief/,
  )
})

test("resolveTaskBrief dual-reads session slice then legacy file", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Dual", session: "ses_dual" })
  await h.open({
    title: "Slice task",
    task: "slice-task",
    session: "ses_dual",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  // Fill session Goal/Scope so the slice has them.
  const raw = await readFile(await h.located("sessions/ses_dual.md"), "utf8")
  await h.putState(
    "sessions/ses_dual.md",
    raw
      .replace(/^Goal:.*$/m, "Goal: shared outcome")
      .replace(/^Scope:.*$/m, "Scope: one package"),
  )
  const task = await loadTask(store, "slice-task")
  const resolved = await resolveTaskBrief(store, "slice-task", task?.briefSession)
  assert.equal(resolved?.source, "session")
  assert.match(resolved?.text ?? "", /Goal: shared outcome/)
  assert.match(resolved?.text ?? "", /Scope: one package/)
  assert.match(resolved?.text ?? "", /Done when: `npm test`/)
  assert.doesNotMatch(resolved?.text ?? "", /## Tasks/)

  await h.brief("legacy-only", "# legacy-only\nGoal: old\nScope: old\nDone when: `true`\n")
  const legacy = await resolveTaskBrief(store, "legacy-only", undefined)
  assert.equal(legacy?.source, "legacy")
  assert.match(legacy?.text ?? "", /Goal: old/)
})
