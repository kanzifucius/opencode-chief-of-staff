import assert from "node:assert/strict"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { registerIdleHook } from "../src/hooks/idle.ts"
import { axisVerdict, lastAssistantText } from "../src/policy/review.ts"
import { loadTask, upsertTask } from "../src/store/tasks.ts"

test("advisory-only submit issues still pass; mandatory issues request changes", () => {
  const done = { status: "done", summary: "ok", evidence: [], changedFiles: [], issues: [] }
  assert.equal(axisVerdict("standards", { ...done, issues: [] }), "passed")
  assert.equal(
    axisVerdict("standards", { ...done, issues: ["advisory | style | a.ts:1 | Rename"] }),
    "passed",
  )
  assert.equal(
    axisVerdict("standards", {
      ...done,
      issues: ["advisory | style | a.ts:1 | Rename", "mandatory | correctness | a.ts:2 | Fix"],
    }),
    "changes-requested",
  )
  assert.equal(axisVerdict("standards", { ...done, issues: ["Missing check"] }), "changes-requested")
})

test("only an unambiguous decision from the current axis counts", () => {
  for (const output of ["", "Spec: approve", "Verdict: passed\nVerdict: unclear", "No report available"]) {
    assert.equal(axisVerdict("standards", undefined, output), "inconclusive")
  }
  assert.equal(lastAssistantText([{ role: "assistant", content: "Verdict: passed" },
    { role: "assistant", parts: [{ type: "reasoning", text: "Verdict: passed" }] }]), undefined)
})

for (const first of ["standards", "spec", "concurrent"]) {
  test(`review idle: ${first} completion and duplicate notifications`, async () => {
    const { left: store } = await independentStores()
    await upsertTask(store, "shared", { status: "in-review" })
    let idle
    const tokens = input => ({ input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
    const observations = { standards: { cost: 1, tokens: tokens(10) }, spec: { cost: 2, tokens: tokens(20) } }
    await registerIdleHook({
      ctx: {
        session: { context: async () => [{ role: "assistant", content: "Verdict: passed" }], hook(name, fn) { assert.equal(name, "experimental.idle"); idle = fn }, get: async ({ sessionID }) => observations[sessionID] },
        model: { list: async () => ({ data: [] }) },
      },
      cfg: { reviewAxes: true, continuation: false }, store, here: store.home, atHome: true,
      continuationSteers: new Map(), liveModels: new Map(),
      jobOf: async id => ({ task: "shared", label: `review/${id.split("_")[0]}` }),
    })
    const finish = sessionID => idle({ sessionID })
    const both = () => Promise.all([finish("standards"), finish("spec")])
    const read = () => loadTask(store, "shared")
    if (first === "concurrent") await both()
    else {
      await finish(first)
      await finish(first)
      const partial = await read()
      assert.equal(partial.review, undefined)
      assert.equal(partial.findings, undefined)
      await finish(first === "spec" ? "standards" : "spec")
    }
    const saved = await read()
    assert.deepEqual(saved.spend, { sessions: observations, cost: 3, tokens: tokens(30) })
    observations.spec = { cost: 4, tokens: tokens(40) }
    delete observations.standards
    assert.deepEqual([saved.reviewStandards, saved.reviewSpec, saved.review, saved.findings],
      ["passed", "passed", "finished", "pending"])
    for (const findings of ["confirmed", "not-reproduced", "none"]) {
      await upsertTask(store, "shared", { findings, status: "done" })
      await both()
      const replayed = await read()
      assert.deepEqual(replayed.spend, {
        sessions: { standards: saved.spend.sessions.standards, spec: observations.spec }, cost: 5, tokens: tokens(50),
      })
      assert.equal(replayed.findings, findings)
      assert.equal(replayed.status, "done")
    }
    await finish("spec_again")
    assert.equal((await read()).findings, "pending")
  })
}
