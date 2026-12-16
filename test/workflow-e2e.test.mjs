// grill -> spec -> tickets -> tasks open with blockers, then dispatch honours the blockers.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { fullHost } from "./harness.mjs"

const SESSION = "ses_e2e"
const ticket = (title, extra = {}) => ({
  title,
  whatToBuild: `${title} works end to end`,
  ac: `WHEN ${title} runs, the system SHALL succeed.`,
  doneWhen: "`npm test`",
  ...extra,
})

test("grill, spec and tickets open every task with blockers wired, and a blocked task will not start", async () => {
  const h = await fullHost({ session: SESSION, useDefaultWorkflow: true })
  await h.sessionStart({ title: "Round invoices", session: SESSION })

  await assert.rejects(() => h.ticketDraft({ session: SESSION, tickets: [ticket("Fix rounding")] }), /not grilled/)

  const decided = await h.sessionDecide({
    session: SESSION,
    question: "Which rounding",
    answer: "half away from zero",
    term: "Invoice",
    definition: "A bill issued to a customer.",
    adr: true,
  })
  assert.match(decided, /GLOSSARY\.md/)
  assert.match(decided, /adr\/0001-which-rounding\.md/)
  await h.docGrill({ session: SESSION, status: "confirmed" })

  await h.specWrite({
    session: SESSION,
    problem: "Invoices round the wrong way.",
    solution: "Round half away from zero at the total.",
    implementation: "Reuse the money helper.",
    testing: "Check the total through the invoice command.",
    outOfScope: "Tax tables.",
    seams: "invoice total",
  })

  await h.ticketDraft({
    session: SESSION,
    tickets: [
      ticket("Fix rounding"),
      ticket("Show rounding", { blockedBy: ["Fix rounding"] }),
      ticket("Export rounding", { blockedBy: ["01-fix-rounding", "Show rounding"] }),
    ],
  })
  const approved = await h.ticketApprove({ session: SESSION })
  assert.match(approved, /Opened fix-rounding, show-rounding, export-rounding/)

  const tasks = path.join("sessions", SESSION, "tasks")
  const second = await readFile(await h.located(`${tasks}/show-rounding.md`), "utf8")
  assert.match(second, /fix-rounding/)
  const third = await readFile(await h.located(`${tasks}/export-rounding.md`), "utf8")
  assert.match(third, /fix-rounding/)
  assert.match(third, /show-rounding/)

  const doc = await readFile(await h.located(`sessions/${SESSION}.md`), "utf8")
  assert.match(doc, /^Approved: yes$/m)
  assert.match(doc, /^## Terms\nInvoice: A bill issued to a customer\.$/m)
  for (const id of ["fix-rounding", "show-rounding", "export-rounding"]) assert.match(doc, new RegExp(`\`${id}\``))

  assert.match(await readFile(path.join(h.home, "wiki/GLOSSARY.md"), "utf8"), /Invoice: A bill issued to a customer\./)
  assert.match(await readFile(path.join(h.home, "wiki/adr/0001-which-rounding.md"), "utf8"), /half away from zero/)

  await h.worktree({ task: "show-rounding", repo: "app" })
  await assert.rejects(
    h.delegate("worker", "[impl] show-rounding x"),
    /show-rounding is waiting on fix-rounding/,
  )
})
