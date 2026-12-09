// task_verify / task_close / brief_close against session brief checklist entries.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { openStore } from "../src/state.ts"
import { loadSessionBrief } from "../src/sessions.ts"
import { upsertTask } from "../src/tasks.ts"
import { fullHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

test("task_verify runs Done when from the session checklist entry", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.briefEnsure({ title: "Verify sprint", session: "ses_verify" })
  await h.open({
    title: "Check pass",
    task: "check-pass",
    session: "ses_verify",
    doneWhen: '`node -e "process.exit(0)"`',
  })
  const raw = await readFile(h.state("sessions/ses_verify.md"), "utf8")
  await h.putState(
    "sessions/ses_verify.md",
    raw
      .replace(/^Goal:.*$/m, "Goal: verify slice")
      .replace(/^Scope:.*$/m, "Scope: tests"),
  )
  await h.size({ task: "check-pass", paths: [h.invoice] })
  await h.rate({ task: "check-pass", files: [h.invoice], ...known })
  await h.worktree({ task: "check-pass", repo: "app" })
  assert.match(await h.verify({ task: "check-pass" }), /^Verify: pass/)
})

test("task_close checks off the session entry and keeps the session brief", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Close sprint", session: "ses_close" })
  await h.open({
    title: "Closable",
    task: "closable-1",
    session: "ses_close",
    doneWhen: "`npm test`",
  })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "closable-1", {
    status: "done",
    findings: "none",
    briefSession: "ses_close",
  })
  const out = await h.close({ task: "closable-1", outcome: "Shipped" })
  assert.match(out, /Closed closable-1/)
  assert.match(out, /checked off closable-1 on session brief ses_close/)
  const brief = await loadSessionBrief(store, "ses_close")
  assert.ok(brief)
  assert.equal(brief.status, "open")
  assert.equal(brief.tasks[0].open, false)
  assert.equal(brief.tasks[0].status, "done")
  await assert.rejects(() => h.taskFile("closable-1"), /ENOENT|no such file/i)
})

test("brief_close refuses open checklist tasks unless force", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Archive", session: "ses_archive" })
  await h.open({ title: "Still open", task: "still-open", session: "ses_archive", doneWhen: "`npm test`" })
  await assert.rejects(h.briefClose({ session: "ses_archive" }), /still has open checklist tasks/)
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "still-open", { status: "done", findings: "none", briefSession: "ses_archive" })
  await h.close({ task: "still-open", outcome: "Done" })
  assert.match(await h.briefClose({ session: "ses_archive" }), /Closed session brief ses_archive/)
  assert.equal(await loadSessionBrief(store, "ses_archive"), undefined)
})
