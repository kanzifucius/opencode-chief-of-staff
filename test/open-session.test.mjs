// task_open binds to a session brief; dual-read prefers the checklist entry.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { openStore } from "../src/state.ts"
import { resolveTaskBrief, loadSessionBrief } from "../src/sessions.ts"
import { loadTask } from "../src/tasks.ts"
import { fullHost } from "./harness.mjs"

test("task_open without a session keeps the legacy path", async () => {
  const h = await fullHost()
  const out = await h.open({ title: "Legacy open" })
  assert.match(out, /Opened legacy-open/)
  assert.match(out, /do not write .*briefs\/legacy-open\.md/)
  const task = await h.taskFile("legacy-open")
  assert.doesNotMatch(task, /brief_session:/)
})

test("task_open with a session requires brief_ensure then appends the checklist", async () => {
  const h = await fullHost()
  await assert.rejects(
    () => h.open({ title: "Needs brief", session: "ses_bind" }),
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
  })
  const store = openStore(h.home, h.stateDir)
  // Fill session Goal/Scope so the slice has them.
  const raw = await readFile(h.state("sessions/ses_dual.md"), "utf8")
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
