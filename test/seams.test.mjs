// Test seams beside Done when, and the high test-first gates when features.seams is on.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { loadSessionDoc } from "../src/store/sessions.ts"
import { loadTask } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { fullHost, PROVIDER, routingHost } from "./harness.mjs"

const seam = {
  name: "invoice rounding",
  catches: "half-up at the service boundary",
  misses: "tax table lookups",
}

async function rateHigh(h, task) {
  await h.stakes({ task, stakes: "high" })
}

test("high implement without seams is accepted under profile routing", async () => {
  const h = await routingHost()
  await h.open({
    title: "High no seams",
    task: "high-no-seams",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  await rateHigh(h, "high-no-seams")
  const sent = await h.delegate("worker", "[impl/high] high-no-seams x")
  assert.match(sent.description, /^\[impl\] high-no-seams/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("task_open seams reach the next high implement and no sibling task leaks", async () => {
  const h = await routingHost({ sessions: true })
  await h.sessionStart({ title: "Seam sprint", session: "ses_seam" })
  const raw = await readFile(await h.located("sessions/ses_seam.md"), "utf8")
  await h.putState(
    "sessions/ses_seam.md",
    raw.replace(/^## Problem$/m, "## Problem\nround invoices").replace(/^## Solution$/m, "## Solution\nbilling"),
  )
  await h.open({
    title: "Fix rounding",
    task: "fix-rounding",
    session: "ses_seam",
    doneWhen: "`npm test`",
    ac: "WHEN amount has >2 decimals, the service SHALL round half-up.",
    seams: [seam],
  })
  await rateHigh(h, "fix-rounding")
  await h.open({
    title: "Sibling seam",
    task: "sibling-seam",
    session: "ses_seam",
    doneWhen: "`npm test`",
    ac: "WHEN the sibling is done, the system SHALL pass its checks.",
    seams: "sibling secret seam",
  })
  const sent = await h.delegate("worker", "[impl/high] fix-rounding x")
  assert.match(sent.prompt, /Seams: invoice rounding/)
  assert.match(sent.prompt, /Red:/)
  assert.doesNotMatch(sent.prompt, /sibling secret seam/)
  const child = await h.start(sent)
  const event = {
    sessionID: child,
    agent: "worker",
    system: [{ type: "text", text: "base" }],
    messages: [],
    tools: { read: {}, write: {} },
    options: {},
  }
  await h.at.hooks.context(event)
  const note = event.system.at(-1)?.text ?? ""
  assert.match(note, /Seams: invoice rounding/)
  assert.doesNotMatch(note, /sibling secret seam/)
  const doc = await loadSessionDoc(openStore(h.home, h.stateDir), "ses_seam")
  assert.match(JSON.stringify(doc?.tasks[0].seams ?? ""), /invoice rounding/)
  const checklist = await readFile(await h.located("sessions/ses_seam.md"), "utf8")
  assert.match(checklist, /Seams: invoice rounding/)
})

test("task_open stores a short seams string and the handoff names it", async () => {
  const h = await fullHost({ worktrees: false, areas: false })
  await h.open({
    title: "String seam",
    task: "string-seam",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
    seams: "invoice public API",
  })
  await h.doc("string-seam", "# string-seam\nProblem: seam\nSolution: billing\nDone when: `npm test`\n")
  const sent = await h.delegate("worker", "[impl/low] string-seam x")
  assert.match(sent.prompt, /Seams: invoice public API/)
  const child = await h.start(sent)
  const event = {
    sessionID: child,
    agent: "worker",
    system: [{ type: "text", text: "base" }],
    messages: [],
    tools: { read: {}, write: {} },
    options: {},
  }
  await h.at.hooks.context(event)
  const note = event.system.at(-1)?.text ?? ""
  assert.match(note, /Seams: invoice public API/)
})

test("high close no longer needs a Red: line", async () => {
  const h = await fullHost()
  await h.open({
    title: "High close",
    task: "high-close",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "high-close", {
    status: "done",
    findings: "none",
    review: "finished",
    verify: "pass",
    stakes: "high",
  })
  await h.putState("reports/high-close.md", "status: done\nChecks passed.\n")
  assert.match(await h.close({ task: "high-close", outcome: "Shipped" }), /Closed high-close/)
})

test("task_open records stakes and refuses other values", async () => {
  const h = await fullHost()
  const base = { doneWhen: "`npm test`", ac: "WHEN done, the system SHALL pass." }
  await h.open({ ...base, title: "Pay", task: "pay", stakes: "high" })
  assert.equal((await loadTask(openStore(h.home, h.stateDir), "pay")).stakes, "high")
  await assert.rejects(h.open({ ...base, title: "Odd", task: "odd", stakes: "medium" }), /stakes must be low or high/)
})

test("a bug implement carries a reproduce-first note and is not gated on a failing verify", async () => {
  const h = await fullHost({ worktrees: false, areas: false })
  await h.open({
    title: "Bug note",
    task: "bug-note",
    kind: "bug",
    doneWhen: "`npm test`",
    ac: "WHEN the bug is fixed, the system SHALL pass its checks.",
  })
  await h.doc("bug-note", "# bug-note\nProblem: fix\nSolution: billing\nDone when: `npm test`\n")
  const sent = await h.delegate("worker", "[impl] bug-note x")
  assert.match(sent.prompt, /Bug: before changing product code, run a Done when command and see it fail/)
})
