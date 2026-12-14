import assert from "node:assert/strict"
import { access, readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost, PROVIDER } from "./harness.mjs"

const known = { cause_known: true, design_choice: true }
const exists = (file) => access(file).then(() => true, () => false)

async function highReady(h, task = "T-1") {
  await h.size({ task, paths: [h.invoice] })
  await h.rate({ task, files: [h.invoice], ...known })
  await h.stakes({ task, stakes: "high" })
  await h.brief(task)
  await h.worktree({ task, repo: "app" })
  const worktree = path.join(h.home, "repos/app.wt", task)
  const impl = await h.start(await h.delegate("worker", `[impl/high] ${task} x`))
  const there = await h.boot(worktree)
  await h.putState(`reports/${task}.md`, "status: done\n")
  await h.idle(there, impl)
  return { worktree, there }
}

test("flag off keeps one [review] and rejects the axis labels", async () => {
  const h = await fullHost({ features: { reviewAxes: false } })
  await highReady(h)
  await assert.rejects(h.delegate("reviewer", "[review/standards] T-1"), /class label/)
  const sent = await h.delegate("reviewer", "[review] T-1")
  assert.equal(sent.agent, "reviewer")
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`)
  assert.doesNotMatch(sent.prompt, /Review axis:/)
  const child = await h.start(sent)
  await h.idle(await h.boot(path.join(h.home, "repos/app.wt/T-1")), child)
  assert.match(await h.taskFile("T-1"), /review: finished/)
  assert.doesNotMatch(await h.taskFile("T-1"), /review_standards:/)
})

test("flag on refuses [review] and routes each axis to a fresh reviewer", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const { worktree } = await highReady(h)
  await assert.rejects(h.delegate("reviewer", "[review] T-1"), /review\/standards.*review\/spec/)
  await assert.rejects(
    h.delegate("reviewer", "[review/standards] T-1", { child: "child-1" }),
    /fresh session/,
  )
  const standards = await h.delegate("reviewer", "[review/standards] T-1")
  const spec = await h.delegate("reviewer", "[review/spec] T-1")
  assert.equal(standards.agent, "reviewer")
  assert.equal(spec.agent, "reviewer")
  assert.equal(standards.model, `${PROVIDER}/tier-strong#high`)
  assert.match(standards.prompt, /Review axis: Standards/)
  assert.match(standards.prompt, /Smell list:/)
  assert.match(standards.prompt, /reports\/T-1-standards\.md/)
  assert.match(spec.prompt, /Review axis: Spec/)
  assert.match(spec.prompt, /Goal:/)
  assert.match(spec.prompt, /reports\/T-1-spec\.md/)
  assert.doesNotMatch(spec.prompt, /Smell list:/)
  assert.match(standards.prompt, new RegExp(`Worktree: ${worktree}`))
})

test("one finished axis does not finish a high review or allow close", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const { there } = await highReady(h)
  h.world.sessionMessages = {}
  const standards = await h.start(await h.delegate("reviewer", "[review/standards] T-1"))
  h.world.sessionMessages[standards] = [{ role: "assistant", content: "Standards: approve. No breach.\n" }]
  await h.idle(there, standards)
  const mid = await h.taskFile("T-1")
  assert.match(mid, /review_standards: finished/)
  assert.doesNotMatch(mid, /review: finished/)
  assert.doesNotMatch(mid, /findings: pending/)
  assert.equal(await readFile(await h.located("reports/T-1-standards.md"), "utf8"), "Standards: approve. No breach.\n")
  assert.equal(await exists(await h.located("reports/T-1-spec.md")), false)
  await assert.rejects(h.close({ task: "T-1", force: true }), /review\/spec/)
  await assert.rejects(h.findings({ task: "T-1", findings: "none" }), /still open/)
  await assert.rejects(h.delegate("worker", "[impl/high] T-1 repair"), /Review axes for T-1 are still open/)
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done" })
  await assert.rejects(h.close({ task: "T-1" }), /profile routing requires a finished review/)
})

test("both axes finish the review, findings need a citation, and reports stay separate", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const { there } = await highReady(h)
  const standards = await h.start(await h.delegate("reviewer", "[review/standards] T-1"))
  h.world.sessionMessages[standards] = [{ role: "assistant", content: [{ type: "text", text: "Standards findings stay here." }] }]
  await h.idle(there, standards)
  const spec = await h.start(await h.delegate("reviewer", "[review/spec] T-1"))
  h.world.sessionMessages[spec] = [{ role: "assistant", content: "Spec findings stay here." }]
  await h.idle(there, spec)
  const after = await h.taskFile("T-1")
  assert.match(after, /review_standards: finished/)
  assert.match(after, /review_spec: finished/)
  assert.match(after, /review: finished/)
  assert.match(after, /findings: pending/)
  const standardsText = await readFile(await h.located("reports/T-1-standards.md"), "utf8")
  const specText = await readFile(await h.located("reports/T-1-spec.md"), "utf8")
  assert.match(standardsText, /Standards findings stay here/)
  assert.match(specText, /Spec findings stay here/)
  assert.doesNotMatch(standardsText, /Spec findings/)
  assert.doesNotMatch(specText, /Standards findings/)
  await assert.rejects(h.findings({ task: "T-1", findings: "confirmed" }), /citations/)
  await assert.rejects(
    h.findings({ task: "T-1", findings: "confirmed", citations: "looks fine" }),
    /file:line plus the standard name/,
  )
  assert.match(
    await h.findings({
      task: "T-1",
      findings: "confirmed",
      axis: "standards",
      citations: "src/invoice.ts:12 CODING_STANDARDS.md no hidden mutation",
    }),
    /Axis: standards/,
  )
})

test("a high task whose single review already finished stays finished", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  await highReady(h)
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done", review: "finished", findings: "none" })
  await assert.rejects(h.close({ task: "T-1" }), (error) => {
    assert.doesNotMatch(String(error), /review has not finished/)
    return true
  })
  assert.match(await h.taskFile("T-1"), /review: finished/)
})

test("features.reviewAxes defaults on and explicit false wins", async () => {
  const { resolveConfig } = await import("../src/config/resolve.ts")
  assert.equal(resolveConfig({}).reviewAxes, true)
  assert.equal(resolveConfig({ features: { reviewAxes: false } }).reviewAxes, false)
  assert.equal(resolveConfig({ features: { reviewAxes: true } }).reviewAxes, true)
})
