// Test seams beside Done when, and the high test-first gates when features.seams is on.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { loadSessionBrief } from "../src/store/sessions.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost, PROVIDER, routingHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }
const high = { cause_known: false, design_choice: false }
const seam = {
  name: "invoice rounding",
  catches: "half-up at the service boundary",
  misses: "tax table lookups",
}

async function rateHigh(h, task) {
  await h.size({ task, paths: h.small })
  await h.rate({ task, files: [h.invoice], ...high })
  await h.stakes({ task, stakes: "high" })
}

test("high implement without seams is accepted under profile routing", async () => {
  const h = await routingHost({ seams: true })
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

test("the same high implement is accepted when features.seams is off", async () => {
  const h = await routingHost({ seams: false })
  await h.open({
    title: "High flag off",
    task: "high-flag-off",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  await rateHigh(h, "high-flag-off")
  const sent = await h.delegate("worker", "[impl/high] high-flag-off x")
  assert.match(sent.description, /^\[impl\] high-flag-off/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("task_seams records a seam and the next high implement includes it", async () => {
  const h = await routingHost({ seams: true, briefs: true })
  await h.briefEnsure({ title: "Seam sprint", session: "ses_seam" })
  const raw = await readFile(await h.located("sessions/ses_seam.md"), "utf8")
  await h.putState(
    "sessions/ses_seam.md",
    raw.replace(/^Goal:.*$/m, "Goal: round invoices").replace(/^Scope:.*$/m, "Scope: billing"),
  )
  await h.open({
    title: "Fix rounding",
    task: "fix-rounding",
    session: "ses_seam",
    doneWhen: "`npm test`",
    ac: "WHEN amount has >2 decimals, the service SHALL round half-up.",
  })
  await rateHigh(h, "fix-rounding")
  const before = await h.delegate("worker", "[impl/high] fix-rounding x")
  assert.match(before.description, /^\[impl\] fix-rounding/)
  assert.match(await h.seams({ task: "fix-rounding", seams: [seam] }), /Recorded seams for fix-rounding/)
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
  const brief = await loadSessionBrief(openStore(h.home, h.stateDir), "ses_seam")
  assert.match(String(brief?.tasks[0].seams ?? ""), /invoice rounding/)
  const checklist = await readFile(await h.located("sessions/ses_seam.md"), "utf8")
  assert.match(checklist, /Seams: invoice rounding/)
})

test("task_open stores a short seams string and the handoff names it", async () => {
  const h = await fullHost({ seams: true, sizing: false, complexity: false, worktrees: false, areas: false })
  await h.open({
    title: "String seam",
    task: "string-seam",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
    seams: "invoice public API",
  })
  await h.brief("string-seam", "# string-seam\nGoal: seam\nScope: billing\nDone when: `npm test`\n")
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

test("low complexity with no seams still implements when features.seams is on", async () => {
  const h = await routingHost({ seams: true, chiefSelfImpl: false })
  await h.size({ task: "low-no-seams", paths: h.small })
  await h.rate({ task: "low-no-seams", files: [h.invoice], ...known })
  await h.stakes({ task: "low-no-seams", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/low] low-no-seams x")
  assert.match(sent.description, /^\[impl\] low-no-seams/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("high close refuses a report with no Red: line when features.seams is on", async () => {
  const h = await fullHost({ seams: true })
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
    complexity: {
      task: "high-close",
      level: "high",
      files: 1,
      dirs: 1,
      cause_known: false,
      design_choice: false,
      paths: [],
      at: new Date().toISOString(),
    },
  })
  await h.putState("reports/high-close.md", "status: done\nChecks passed.\n")
  await assert.rejects(h.close({ task: "high-close" }), /no Red: line/)
  await h.putState("reports/high-close.md", "status: done\nRed: npm test -- rounding\nGreen: npm test\n")
  assert.match(await h.close({ task: "high-close", outcome: "Shipped" }), /Closed high-close/)
})

test("force abandons a high task whose report has no Red: line", async () => {
  const h = await fullHost({ seams: true })
  await h.open({
    title: "High abandon",
    task: "high-abandon",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "high-abandon", {
    status: "running",
    findings: "none",
    review: "finished",
    complexity: {
      task: "high-abandon",
      level: "high",
      files: 1,
      dirs: 1,
      cause_known: false,
      design_choice: false,
      paths: [],
      at: new Date().toISOString(),
    },
  })
  await h.putState("reports/high-abandon.md", "status: blocked\n")
  assert.match(await h.close({ task: "high-abandon", force: true }), /Closed high-abandon/)
})
