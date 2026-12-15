// features.spec: ticket_draft stores a breakdown, ticket_approve gates later opens.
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
  { title: "Fix rounding", delivers: "the invoice total rounds half away from zero" },
  {
    title: "Show rounding",
    delivers: "the receipt shows the rounded total",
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
  assert.doesNotMatch(off.agents.chief.system, /ticket_draft/)
  const on = await fullHost({ features: { spec: true } })
  assert.equal(typeof on.tools.ticket_draft.execute, "function")
  assert.equal(typeof on.tools.ticket_approve.execute, "function")
  assert.match(on.agents.chief.system, /call `ticket_draft`/)
  assert.match(on.agents.chief.system, /ticket_approve/)
  assert.match(on.agents.chief.system, /does not open tasks/)
})

test("with the flag off, a second task still opens with a blocker and no draft", async () => {
  const h = await fullHost({ features: { spec: false } })
  await h.briefEnsure({ title: "Flag off", session: "ses_ticket_off" })
  await h.open({ title: "Fix rounding", task: "ticket-off-one", session: "ses_ticket_off", ...OPEN })
  const second = await h.open({
    title: "Show rounding",
    task: "ticket-off-two",
    session: "ses_ticket_off",
    blockedBy: ["ticket-off-one"],
    ...OPEN,
  })
  assert.match(second, /Opened ticket-off-two/)
})

test("ticket_draft does not create task files", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Draft only", session: "ses_draft" })
  const before = await taskNames(h)
  const out = await h.ticketDraft({ session: "ses_draft", tickets: DRAFT })
  assert.match(out, /No task was opened/)
  assert.deepEqual(await taskNames(h), before)
  const brief = await readFile(await h.located("sessions/ses_draft.md"), "utf8")
  assert.match(brief, /^## Tickets$/m)
  assert.match(brief, /^Approved: no$/m)
  assert.match(brief, /^- title: Fix rounding$/m)
  assert.match(brief, /^  delivers: the invoice total rounds half away from zero$/m)
  assert.match(brief, /^  blocked by: Fix rounding$/m)
  assert.match(brief, /^## Tasks$/m)
  assert.ok(brief.indexOf("## Tickets") < brief.indexOf("## Tasks"))
})

test("one-task sessions still open without a draft", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "One task", session: "ses_one_ticket" })
  const first = await h.open({ title: "Only fix", task: "ticket-only", session: "ses_one_ticket", ...OPEN })
  assert.match(first, /Opened ticket-only/)
})

test("an unapproved edge refuses, then the approved blocker opens both tasks", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Approved edges", session: "ses_approve" })
  await h.open({ title: "Fix rounding", task: "round-one", session: "ses_approve", ...OPEN })
  await h.specWrite({ ...SPEC, session: "ses_approve" })
  await assert.rejects(
    () =>
      h.open({
        title: "Show rounding",
        task: "round-two",
        session: "ses_approve",
        blockedBy: ["round-one"],
        ...OPEN,
      }),
    /no approved ticket draft/,
  )
  await h.ticketDraft({ session: "ses_approve", tickets: DRAFT })
  await assert.rejects(
    () =>
      h.open({
        title: "Show rounding",
        task: "round-two",
        session: "ses_approve",
        blockedBy: ["round-one"],
        ...OPEN,
      }),
    /no approved ticket draft/,
  )
  const approved = await h.ticketApprove({ session: "ses_approve" })
  assert.match(approved, /Approved 2 tickets/)
  const second = await h.open({
    title: "Show rounding",
    task: "round-two",
    session: "ses_approve",
    blockedBy: ["round-one"],
    ...OPEN,
  })
  assert.match(second, /Opened round-two/)
  const brief = await readFile(await h.located("sessions/ses_approve.md"), "utf8")
  assert.match(brief, /^Approved: yes$/m)
  assert.match(brief, /blocked by: round-one/)
})

test("task_open refuses an edge the approved draft did not name", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Extra edge", session: "ses_extra" })
  await h.open({ title: "Fix rounding", task: "extra-one", session: "ses_extra", ...OPEN })
  await h.specWrite({ ...SPEC, session: "ses_extra" })
  await h.ticketDraft({
    session: "ses_extra",
    tickets: [
      { title: "Fix rounding", delivers: "the rounded total" },
      { title: "Side note", delivers: "a note with no blocker" },
      { title: "Show rounding", delivers: "the receipt", blockedBy: ["Fix rounding"] },
    ],
  })
  await h.ticketApprove({ session: "ses_extra" })
  await h.open({ title: "Side note", task: "extra-side", session: "ses_extra", ...OPEN })
  await assert.rejects(
    () =>
      h.open({
        title: "Show rounding",
        task: "extra-two",
        session: "ses_extra",
        blockedBy: ["extra-one", "extra-side"],
        ...OPEN,
      }),
    /approved ticket draft did not name/,
  )
  const second = await h.open({
    title: "Show rounding",
    task: "extra-two",
    session: "ses_extra",
    blockedBy: ["extra-one"],
    ...OPEN,
  })
  assert.match(second, /Opened extra-two/)
})

test("a new draft clears approval until ticket_approve", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Redraft", session: "ses_redraft" })
  await h.open({ title: "Fix rounding", task: "redraft-one", session: "ses_redraft", ...OPEN })
  await h.specWrite({ ...SPEC, session: "ses_redraft" })
  await h.ticketDraft({ session: "ses_redraft", tickets: DRAFT })
  await h.ticketApprove({ session: "ses_redraft" })
  await h.ticketDraft({
    session: "ses_redraft",
    tickets: [
      { title: "Fix rounding", delivers: "the rounded total" },
      { title: "Show rounding", delivers: "the receipt" },
    ],
  })
  await assert.rejects(
    () => h.open({ title: "Show rounding", task: "redraft-two", session: "ses_redraft", ...OPEN }),
    /no approved ticket draft/,
  )
})

test("ticket_approve refuses when there is no draft", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "No draft", session: "ses_nodraft" })
  await assert.rejects(() => h.ticketApprove({ session: "ses_nodraft" }), /no ticket draft/)
})

test("checklist regeneration leaves the ticket draft in place", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Keep draft", session: "ses_keep" })
  await h.ticketDraft({ session: "ses_keep", tickets: DRAFT })
  await h.ticketApprove({ session: "ses_keep" })
  await h.open({ title: "Fix rounding", task: "keep-one", session: "ses_keep", ...OPEN })
  const brief = await readFile(await h.located("sessions/ses_keep.md"), "utf8")
  assert.match(brief, /^## Tickets$/m)
  assert.match(brief, /^Approved: yes$/m)
  assert.match(brief, /^- title: Show rounding$/m)
  assert.match(brief, /`keep-one`/)
})

test("ticket_draft refuses an ungrilled brief only when features.grill is also on", async () => {
  const plain = await fullHost({ features: { spec: true } })
  await plain.briefEnsure({ title: "Grill off", session: "ses_ticket_plain" })
  const wrote = await plain.ticketDraft({ session: "ses_ticket_plain", tickets: DRAFT })
  assert.match(wrote, /Drafted 2 tickets/)

  const both = await fullHost({ features: { spec: true, grill: true } })
  await both.briefEnsure({ title: "Grill on", session: "ses_ticket_both" })
  await assert.rejects(
    () => both.ticketDraft({ session: "ses_ticket_both", tickets: DRAFT }),
    /not grilled\. Call brief_grill/,
  )
  await both.briefGrill({ session: "ses_ticket_both", status: "skipped", reason: "single known fix" })
  const after = await both.ticketDraft({ session: "ses_ticket_both", tickets: DRAFT })
  assert.match(after, /Drafted 2 tickets/)
})

test("legacy task_open with no session stays open when features.spec is on", async () => {
  const h = await fullHost({ features: { spec: true } })
  const out = await h.open({ title: "Legacy ticket", task: "legacy-ticket", ...OPEN })
  assert.match(out, /Opened legacy-ticket/)
})
