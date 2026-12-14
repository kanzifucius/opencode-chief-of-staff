// Prototype-first gate: an open design choice needs a recorded verdict before implement.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { loadTask, upsertTask } from "../src/store/tasks.ts"
import { runTaskPr } from "../src/tools/pr.ts"
import { fullHost, PROVIDER, routingHost } from "./harness.mjs"

const openChoice = { cause_known: true, design_choice: true }
const settled = { cause_known: true, design_choice: false }

async function rate(h, task, facts) {
  await h.size({ task, paths: h.small ?? [h.invoice] })
  await h.rate({ task, files: [h.invoice], ...facts })
  await h.stakes({ task, stakes: "high" })
}

async function openProduct(h, task) {
  await h.open({
    title: task,
    task,
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
}

test("an open design choice refuses implement when features.prototype is on", async () => {
  const h = await routingHost({ prototype: true })
  await openProduct(h, "open-choice")
  await rate(h, "open-choice", openChoice)
  await assert.rejects(
    h.delegate("worker", "[impl/high] open-choice x"),
    /Design choice is still open for open-choice/,
  )
})

test("a recorded prototype verdict allows implement", async () => {
  const h = await routingHost({ prototype: true })
  await openProduct(h, "verdict-ready")
  await rate(h, "verdict-ready", openChoice)
  await assert.rejects(h.delegate("worker", "[impl/high] verdict-ready x"), /Design choice is still open/)
  assert.match(
    await h.prototype({
      task: "verdict-ready",
      verdict: "round half-up at the service boundary",
      question: "Where should invoice rounding happen?",
    }),
    /Recorded prototype verdict for verdict-ready/,
  )
  const sent = await h.delegate("worker", "[impl/high] verdict-ready x")
  assert.match(sent.description, /^\[impl\] verdict-ready/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("the implement hand-off quotes the recorded verdict", async () => {
  const h = await fullHost({ prototype: true })
  await h.open({
    title: "Verdict handoff",
    task: "verdict-handoff",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  await h.brief("verdict-handoff", "# verdict-handoff\nGoal: round\nScope: billing\nDone when: `npm test`\n")
  await rate(h, "verdict-handoff", openChoice)
  await h.worktree({ task: "verdict-handoff", repo: "app" })
  await h.prototype({
    task: "verdict-handoff",
    verdict: "round half-up at the service boundary",
    question: "Where should invoice rounding happen?",
  })
  const sent = await h.delegate("worker", "[impl/high] verdict-handoff x")
  assert.match(sent.prompt, /Prototype verdict: round half-up at the service boundary/)
  assert.match(sent.prompt, /Do not cherry-pick a prototype branch wholesale/)
})

test("design_choice false is unaffected when features.prototype is on", async () => {
  const h = await routingHost({ prototype: true })
  await openProduct(h, "settled-choice")
  await rate(h, "settled-choice", settled)
  const sent = await h.delegate("worker", "[impl/normal] settled-choice x")
  assert.match(sent.description, /^\[impl\] settled-choice/)
})

test("an open design choice still implements when features.prototype is off", async () => {
  const h = await routingHost({ prototype: false })
  await openProduct(h, "flag-off")
  await rate(h, "flag-off", openChoice)
  const sent = await h.delegate("worker", "[impl/high] flag-off x")
  assert.match(sent.description, /^\[impl\] flag-off/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("a later rating with design_choice false clears the prototype gate", async () => {
  const h = await routingHost({ prototype: true })
  await openProduct(h, "rerated")
  await rate(h, "rerated", openChoice)
  await assert.rejects(h.delegate("worker", "[impl/high] rerated x"), /Design choice is still open/)
  await h.rate({ task: "rerated", files: [h.invoice], ...settled })
  const sent = await h.delegate("worker", "[impl/normal] rerated x")
  assert.match(sent.description, /^\[impl\] rerated/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("task_pr refuses a prototype branch until the chief says the verdict is the implementation", async () => {
  const h = await fullHost({ prototype: true, prPush: "allow" })
  await h.open({
    title: "Product",
    task: "product-task",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  await h.open({
    title: "Throwaway",
    task: "proto-task",
    doneWhen: "`npm test`",
    ac: "WHEN the prototype answers, the system SHALL record the verdict.",
  })
  await h.prototype({
    task: "product-task",
    verdict: "use the existing rounder",
    question: "New rounder or the existing one?",
    prototypeTask: "proto-task",
  })
  const store = openStore(h.home, h.stateDir)
  const proto = await loadTask(store, "proto-task")
  assert.equal(proto?.prototypeOf, "product-task")
  await upsertTask(store, "proto-task", { status: "done", stakes: "low" })
  await assert.rejects(
    runTaskPr(
      { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
      store,
      { task: "proto-task", dryRun: true, force: true },
    ),
    /throwaway prototype for product-task/,
  )
  assert.match(
    await h.prototype({ task: "proto-task", implements: true }),
    /Recorded that proto-task is the implementation/,
  )
})
