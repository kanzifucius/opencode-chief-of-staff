import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { openStore } from "../src/store/paths.ts"
import { loadSessionBrief } from "../src/store/sessions.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

const done = {
  doneWhen: "`true`",
  ac: "WHEN the task is done, the system SHALL pass its checks.",
}

async function finishedBrief(h, session) {
  await h.briefEnsure({ title: "Retro", session })
  await h.open({ title: "Done item", task: "done-item", session, ...done })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "done-item", { status: "done", findings: "none", review: "finished", verify: "pass", briefSession: session })
  await h.close({ task: "done-item", outcome: "Done" })
  return store
}

test("close.retro defaults on, explicit false wins, and a flat closeRetro key is ignored", () => {
  assert.equal(resolveConfig({}).closeRetro, true)
  assert.equal(resolveConfig({ close: { retro: false } }).closeRetro, false)
  assert.equal(resolveConfig({ close: { retro: true } }).closeRetro, true)
  assert.equal(resolveConfig({ closeRetro: false }).closeRetro, true)
  assert.equal(resolveConfig({ close: { retro: null } }).closeRetro, true)
})

test("flag off brief_close archives with no retro line", async () => {
  const h = await fullHost({ close: { retro: false } })
  const store = await finishedBrief(h, "ses_retro_off")
  assert.match(await h.briefClose({ session: "ses_retro_off" }), /Archived session brief ses_retro_off/)
  assert.equal((await loadSessionBrief(store, "ses_retro_off"))?.status, "closed")
})

test("flag on refuses brief_close until brief_retro, then archives", async () => {
  const h = await fullHost({ close: { retro: true } })
  const store = await finishedBrief(h, "ses_retro_on")
  await assert.rejects(h.briefClose({ session: "ses_retro_on" }), /no retro/)
  assert.equal((await loadSessionBrief(store, "ses_retro_on"))?.status, "open")
  assert.match(
    await h.briefRetro({
      session: "ses_retro_on",
      proposal: "Add a check that a scout reply names the file it read.",
    }),
    /Retro: Add a check/,
  )
  const text = await readFile(await h.located("sessions/ses_retro_on.md"), "utf8")
  const marker = text.indexOf("<!-- chief:tasks:end -->")
  assert.ok(marker >= 0)
  assert.ok(text.indexOf("Retro: Add a check") > marker)
  assert.match(await h.briefClose({ session: "ses_retro_on" }), /Archived session brief ses_retro_on/)
  assert.doesNotMatch(await h.briefClose({ session: "ses_retro_on" }), /Retro skipped/)
})

test("flag on force archives and reports the skipped retro", async () => {
  const h = await fullHost({ close: { retro: true } })
  await finishedBrief(h, "ses_retro_force")
  assert.match(
    await h.briefClose({ session: "ses_retro_force", force: true }),
    /Archived session brief ses_retro_force.*Retro skipped/,
  )
})

test("flag on none records a reason and brief_close then succeeds", async () => {
  const h = await fullHost({ close: { retro: true } })
  await finishedBrief(h, "ses_retro_none")
  await assert.rejects(h.briefRetro({ session: "ses_retro_none", none: true }), /reason/)
  assert.match(
    await h.briefRetro({ session: "ses_retro_none", none: true, reason: "No friction in this session." }),
    /Retro: none\. No friction/,
  )
  assert.match(await h.briefClose({ session: "ses_retro_none" }), /Archived session brief ses_retro_none/)
})

test("flag on task_close does not require a retro", async () => {
  const h = await fullHost({ close: { retro: true } })
  await h.briefEnsure({ title: "Task close", session: "ses_task_close" })
  await h.open({ title: "Closable", task: "closable-retro", session: "ses_task_close", ...done })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "closable-retro", {
    status: "done",
    findings: "none",
    review: "finished",
    verify: "pass",
    briefSession: "ses_task_close",
  })
  const out = await h.close({ task: "closable-retro", outcome: "Shipped" })
  assert.match(out, /Closed closable-retro/)
  assert.equal((await loadSessionBrief(store, "ses_task_close"))?.status, "open")
})

test("chief-close-brief refuses without a retro when close.retro is on", async () => {
  const h = await fullHost({ close: { retro: true } })
  await finishedBrief(h, "ses_retro_cmd")
  const reply = await h.runCommand("chief-close-brief", "ses_retro_cmd", "ses_retro_cmd")
  assert.match(reply.text, /no retro/)
  const store = openStore(h.home, h.stateDir)
  assert.equal((await loadSessionBrief(store, "ses_retro_cmd"))?.status, "open")
})
