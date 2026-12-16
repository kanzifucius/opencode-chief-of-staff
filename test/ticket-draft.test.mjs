// features.spec: ticket_draft stores a breakdown, ticket_approve opens every ticket as a task.
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { test } from "node:test"
import { fullHost } from "./harness.mjs"

const OPEN = {
  doneWhen: "`npm test`",
  ac: "WHEN opened, the task SHALL exist.",
}

const SPEC = {
  problem: "Invoices round the wrong way.",
  solution: "Round half away from zero at the invoice total.",
  implementation: "Keep the existing money helper.",
  testing: "Check the rounded total through the invoice command.",
  outOfScope: "Tax tables stay as they are.",
  seams: "invoice total",
}

const DRAFT = [
  {
    title: "Fix rounding",
    whatToBuild: "the invoice total rounds half away from zero",
    ac: "WHEN a total is rounded, it SHALL round half away from zero.",
    doneWhen: "`npm test`",
  },
  {
    title: "Show rounding",
    whatToBuild: "the receipt shows the rounded total",
    ac: "WHEN a receipt prints, it SHALL show the rounded total.",
    doneWhen: "`npm test`",
    blockedBy: ["Fix rounding"],
  },
]

async function taskNames(h) {
  const names = []
  for (const root of ["sessions", "archive"]) {
    for (const folder of await readdir(h.state(root)).catch(() => [])) {
      names.push(...(await readdir(h.state(root, folder, "tasks")).catch(() => [])))
    }
  }
  return names.filter((name) => name.endsWith(".md")).sort()
}

test("ticket tools are registered only when features.spec is on", async () => {
  const off = await fullHost({ features: { spec: false } })
  assert.equal(off.tools.ticket_draft, undefined)
  assert.equal(off.tools.ticket_approve, undefined)
  const on = await fullHost({ features: { spec: true } })
  assert.equal(typeof on.tools.ticket_draft.execute, "function")
  assert.equal(typeof on.tools.ticket_approve.execute, "function")
})

test("ticket_draft writes NN-slug blocks and does not create task files", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Draft only", session: "ses_draft" })
  const before = await taskNames(h)
  const out = await h.ticketDraft({ session: "ses_draft", tickets: DRAFT })
  assert.match(out, /No task was opened/)
  assert.deepEqual(await taskNames(h), before)
  const doc = await readFile(await h.located("sessions/ses_draft.md"), "utf8")
  assert.match(doc, /^## Tickets$/m)
  assert.match(doc, /^Approved: no$/m)
  assert.match(doc, /^### 01-fix-rounding$/m)
  assert.match(doc, /^### 02-show-rounding$/m)
  assert.match(doc, /^What to build: the invoice total rounds half away from zero$/m)
  assert.match(doc, /^Blocked by: 01-fix-rounding$/m)
  assert.match(doc, /^Acceptance criteria: WHEN a receipt prints/m)
  assert.match(doc, /^Status: draft$/m)
  assert.ok(doc.indexOf("## Tickets") < doc.indexOf("## Tasks"))
})

test("ticket_draft refuses a ticket with no acceptance criteria or runnable done-when", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Bad draft", session: "ses_bad" })
  await assert.rejects(
    () => h.ticketDraft({ session: "ses_bad", tickets: [{ ...DRAFT[0], ac: "" }] }),
    /acceptance criteria/,
  )
  await assert.rejects(
    () => h.ticketDraft({ session: "ses_bad", tickets: [{ ...DRAFT[0], doneWhen: "it works" }] }),
    /not runnable/,
  )
})

test("ticket_approve refuses until the spec has a seam, then opens every ticket with blockers", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Approved edges", session: "ses_approve" })
  await h.ticketDraft({ session: "ses_approve", tickets: DRAFT })
  await assert.rejects(() => h.ticketApprove({ session: "ses_approve" }), /no spec yet/)
  await h.specWrite({ ...SPEC, session: "ses_approve" })
  const approved = await h.ticketApprove({ session: "ses_approve" })
  assert.match(approved, /Approved 2 tickets/)
  assert.match(approved, /Opened fix-rounding, show-rounding/)
  const names = await taskNames(h)
  assert.equal(names.length, 2)
  const second = await readFile(await h.located("sessions/ses_approve/tasks/show-rounding.md"), "utf8")
  assert.match(second, /blocked_by:[\s\S]*fix-rounding/)
  const doc = await readFile(await h.located("sessions/ses_approve.md"), "utf8")
  assert.match(doc, /^Approved: yes$/m)
  assert.match(doc, /^Status: open: show-rounding$/m)
  assert.match(doc, /`fix-rounding`/)
})

test("re-running ticket_approve opens only tickets without a task", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Rerun", session: "ses_rerun" })
  await h.specWrite({ ...SPEC, session: "ses_rerun" })
  await h.ticketDraft({ session: "ses_rerun", tickets: DRAFT })
  await h.ticketApprove({ session: "ses_rerun" })
  const again = await h.ticketApprove({ session: "ses_rerun" })
  assert.match(again, /Every ticket already had a task/)
  assert.equal((await taskNames(h)).length, 2)
})

test("a ticket blocked by an unknown name is refused at draft time", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Unknown edge", session: "ses_unknown" })
  await assert.rejects(
    () => h.ticketDraft({ session: "ses_unknown", tickets: [{ ...DRAFT[0], blockedBy: ["Nothing"] }] }),
    /not another ticket/,
  )
})

test("one-task sessions still open with task_open and no draft", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "One task", session: "ses_one_ticket" })
  const first = await h.open({ title: "Only fix", task: "ticket-only", session: "ses_one_ticket", ...OPEN })
  assert.match(first, /Opened ticket-only/)
})

test("task_open no longer needs an approved draft for a later task", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "No ticket gate", session: "ses_nogate" })
  await h.open({ title: "Fix rounding", task: "gate-one", session: "ses_nogate", ...OPEN })
  await h.specWrite({ ...SPEC, session: "ses_nogate" })
  const second = await h.open({ title: "Show rounding", task: "gate-two", session: "ses_nogate", blockedBy: ["gate-one"], ...OPEN })
  assert.match(second, /Opened gate-two/)
})

test("ticket_approve refuses when there is no draft", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "No draft", session: "ses_nodraft" })
  await assert.rejects(() => h.ticketApprove({ session: "ses_nodraft" }), /no ticket draft/)
})

test("checklist regeneration leaves the ticket draft in place", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Keep draft", session: "ses_keep" })
  await h.ticketDraft({ session: "ses_keep", tickets: DRAFT })
  await h.open({ title: "Side task", task: "keep-one", session: "ses_keep", ...OPEN })
  const doc = await readFile(await h.located("sessions/ses_keep.md"), "utf8")
  assert.match(doc, /^## Tickets$/m)
  assert.match(doc, /^### 02-show-rounding$/m)
  assert.match(doc, /`keep-one`/)
})
