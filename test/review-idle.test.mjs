import assert from "node:assert/strict"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { registerIdleHook } from "../src/hooks/idle.ts"
import { axisVerdict, lastAssistantText } from "../src/policy/review.ts"
import { loadTask } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { bindRun, routeRun } from "../src/store/runs.ts"
import { submitTool } from "../src/tools/submit.ts"

test("advisory-only submit issues still pass; mandatory issues request changes", () => {
  const done = { status: "done", summary: "ok", evidence: [], changedFiles: [], issues: [] }
  assert.equal(axisVerdict({ ...done, issues: [] }), "passed")
  assert.equal(
    axisVerdict({ ...done, issues: ["advisory | style | a.ts:1 | Rename"] }),
    "passed",
  )
  assert.equal(
    axisVerdict({
      ...done,
      issues: ["advisory | style | a.ts:1 | Rename", "mandatory | correctness | a.ts:2 | Fix"],
    }),
    "changes-requested",
  )
  assert.equal(axisVerdict({ ...done, issues: ["Missing check"] }), "changes-requested")
})

test("reply prose never yields a verdict; only a submission does", () => {
  assert.equal(axisVerdict(undefined), "inconclusive")
  assert.equal(lastAssistantText([{ role: "assistant", content: "Verdict: passed" },
    { role: "assistant", parts: [{ type: "reasoning", text: "Verdict: passed" }] }]), undefined)
})

for (const first of ["standards", "spec", "concurrent"]) {
  test(`review idle: ${first} completion and duplicate notifications`, async () => {
    const { left: store } = await independentStores()
    await upsertTask(store, "shared", { status: "in-review" })
    let idle
    const jobs = {}
    let runs = 0
    const bind = async sessionID => {
      const label = `review/${sessionID.split("_")[0]}`
      const runId = `cos-${String(++runs).padStart(8, "0")}`
      await routeRun(store, runId, { task: "shared", label }, "agent", "a/one")
      jobs[sessionID] = await bindRun(store, runId, sessionID)
      await submitTool(store).execute({ task: "shared", status: "done", summary: "ok", evidence: [], changedFiles: [], issues: [] }, { sessionID })
    }
    for (const id of ["standards", "spec", "spec_again"]) await bind(id)
    const tokens = input => ({ input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
    const observations = { standards: { cost: 1, tokens: tokens(10) }, spec: { cost: 2, tokens: tokens(20) } }
    await registerIdleHook({
      ctx: {
        session: { context: async () => [{ role: "assistant", content: "Verdict: passed" }], hook(name, fn) { assert.equal(name, "experimental.idle"); idle = fn }, get: async ({ sessionID }) => observations[sessionID] },
        model: { list: async () => ({ data: [] }) },
      },
      cfg: { reviewAxes: true, continuation: false }, store, here: store.home, atHome: true,
      continuationSteers: new Map(), liveModels: new Map(),
      jobOf: async id => jobs[id],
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
    // A later run for an axis another session already settled is ignored.
    await finish("spec_again")
    assert.equal((await read()).findings, "none")
  })
}
