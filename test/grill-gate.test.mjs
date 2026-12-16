// features.grill refuses task_open until the session is confirmed or skipped.
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { fullHost } from "./harness.mjs"

const OPEN = {
  doneWhen: "`npm test`",
  ac: "WHEN opened, the task SHALL exist.",
}

test("the grill gate follows features.workflow and a flat grill key is ignored", () => {
  assert.equal(resolveConfig({}).grill, true)
  assert.equal(resolveConfig({ features: { workflow: "light" } }).grill, false)
  assert.equal(resolveConfig({ features: { workflow: "full" } }).grill, true)
  assert.equal(resolveConfig({ grill: false }).grill, true)
})

test("product defaults refuse an unmarked grill, and a one-line skip opens the task", async () => {
  const h = await fullHost({ useDefaultWorkflow: true })
  await h.sessionStart({ title: "Default grill", session: "ses_default" })
  await assert.rejects(
    () => h.open({ title: "Too soon", task: "default-too-soon", session: "ses_default", ...OPEN }),
    /Call session_decide/,
  )
  await h.docGrill({ session: "ses_default", status: "skipped", reason: "single known fix" })
  const skipped = await h.open({ title: "Skipped", task: "default-skipped", session: "ses_default", ...OPEN })
  assert.match(skipped, /Opened default-skipped/)
})

test("with the flag off, task_open succeeds with no grill mark", async () => {
  const h = await fullHost({ features: { grill: false } })
  await h.sessionStart({ title: "Flag off", session: "ses_off" })
  const out = await h.open({ title: "Flag off", task: "flag-off", session: "ses_off", ...OPEN })
  assert.match(out, /Opened flag-off/)
})

test("with the flag on, task_open refuses an unmarked doc and names session_decide", async () => {
  const h = await fullHost({ features: { grill: true } })
  assert.match(h.tools.task_open.description, /session_decide/)
  await h.sessionStart({ title: "Needs grill", session: "ses_gate" })
  await assert.rejects(
    () => h.open({ title: "Too soon", task: "too-soon", session: "ses_gate", ...OPEN }),
    /not grilled\. Call session_decide/,
  )
  await assert.rejects(
    () => h.tools.task_open.execute(
      { title: "Too soon", task: "too-soon", ...OPEN },
      { sessionID: "ses_gate" },
    ),
    /Call session_decide/,
  )
})

test("with the flag on, task_open succeeds after confirm with one decision, and after skip", async () => {
  const h = await fullHost({ features: { grill: true } })
  await h.sessionStart({ title: "Confirm", session: "ses_ok" })
  await h.sessionDecide({
    session: "ses_ok",
    question: "Which branch",
    answer: "main",
    date: "2026-12-12",
  })
  await h.docGrill({ session: "ses_ok", status: "confirmed", reason: "user confirmed" })
  const confirmed = await h.open({ title: "Confirmed", task: "confirmed-open", session: "ses_ok", ...OPEN })
  assert.match(confirmed, /Opened confirmed-open/)

  await h.sessionStart({ title: "Skip", session: "ses_skip" })
  await h.docGrill({ session: "ses_skip", status: "skipped", reason: "single known fix" })
  const skipped = await h.open({ title: "Skipped", task: "skipped-open", session: "ses_skip", ...OPEN })
  assert.match(skipped, /Opened skipped-open/)

  await h.sessionStart({ title: "Nothing", session: "ses_none" })
  await h.docGrill({
    session: "ses_none",
    status: "confirmed",
    reason: "the user confirmed there was nothing to decide",
  })
  const none = await h.open({ title: "Nothing", task: "nothing-open", session: "ses_none", ...OPEN })
  assert.match(none, /Opened nothing-open/)
})

test("confirmed with an empty Decisions section refuses", async () => {
  const h = await fullHost({ features: { grill: true } })
  await h.sessionStart({ title: "Empty confirm", session: "ses_empty" })
  await assert.rejects(
    () => h.docGrill({ session: "ses_empty", status: "confirmed", reason: "looks fine" }),
    /nothing to decide/,
  )
  const path = await h.located("sessions/ses_empty.md")
  const text = await readFile(path, "utf8")
  await writeFile(path, text.replace(/^status: open$/m, "status: open\ngrill: confirmed\ngrill_reason: looks fine"))
  await assert.rejects(
    () => h.open({ title: "Empty", task: "empty-open", session: "ses_empty", ...OPEN }),
    /## Decisions is empty/,
  )
})

test("legacy task_open with no session stays open when the flag is on", async () => {
  const h = await fullHost({ features: { grill: true } })
  const out = await h.open({ title: "Legacy grill", task: "legacy-grill", ...OPEN })
  assert.match(out, /Opened legacy-grill/)
})
