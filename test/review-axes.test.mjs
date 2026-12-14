import assert from "node:assert/strict"
import { access, writeFile, readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { submitTool } from "../src/tools/submit.ts"
import { openStore } from "../src/store/paths.ts"
import { loadTask, upsertTask } from "../src/store/tasks.ts"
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

test("an interrupted implementation retains the host observation", async () => {
  const h = await fullHost({ sizing: false, complexity: false, continuation: false })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-mid" }
  h.world.sessionCosts[child] = { cost: 0.12 }
  await h.idle(await h.boot(path.join(h.home, "repos/app.wt/T-1")), child)
  const [run] = await openStore(h.home, h.stateDir).all("runs")
  assert.equal(run.outcome, "interrupted")
  assert.equal(run.actual, `${PROVIDER}/tier-mid`)
  assert.equal(run.spend.cost, 0.12)
  assert.equal(run.reportWritten, false)
  assert.equal(run.parent, "chief")
  assert.equal(run.agent, "worker")
})

test("durable runs survive restart, parallel axes, retries and replay", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const { worktree } = await highReady(h)
  const store = openStore(h.home, h.stateDir)
  const standards = await h.delegate("reviewer", "[review/standards] T-1")
  const spec = await h.delegate("reviewer", "[review/spec] T-1")
  const restarted = await h.boot(h.home)
  const bind = (sessionID, sent) => restarted.hooks.prompt({ sessionID, prompt: { text: sent.prompt } })
  await bind("a", standards)
  await bind("b", spec)
  await bind("replay", standards)
  const there = await h.boot(worktree)
  h.world.sessionMessages.a = [{ role: "assistant", content: "Verdict: passed" }]
  await Promise.all([h.idle(there, "a"), h.idle(there, "b")])
  await h.idle(await h.boot(worktree), "a")
  await h.delegate("reviewer", "[review/spec] T-1")
  const runs = await store.all("runs")
  assert.equal(new Set(runs.map(run => run.runId)).size, 4)
  const a = runs.find(run => run.child === "a")
  assert.equal(a.label, "review/standards")
  assert.equal(a.requested, standards.model)
  assert.equal(a.duplicatePrompts, 1)
  assert.equal(a.duplicateIdles, 1)
  assert.ok(a.routedAt && a.startedAt && a.finishedAt)
  assert.equal(runs.find(run => run.child === "b").outcome, "inconclusive")
  assert.ok(runs.some(run => !run.child && !run.finishedAt))
  assert.match(await h.taskFile("T-1"), /review_spec: inconclusive/)
  assert.doesNotMatch(await h.taskFile("T-1"), /review: finished/)
})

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
  assert.match(mid, /review_standards: passed/)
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
  h.world.sessionMessages[standards] = [{ role: "assistant", content: [{ type: "text", text: "Verdict: passed\nStandards findings stay here." }] }]
  await h.idle(there, standards)
  const spec = await h.start(await h.delegate("reviewer", "[review/spec] T-1"))
  h.world.sessionMessages[spec] = [{ role: "assistant", content: "Verdict: passed\nSpec findings stay here." }]
  await h.idle(there, spec)
  const after = await h.taskFile("T-1")
  assert.match(after, /review_standards: passed/)
  assert.match(after, /review_spec: passed/)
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

test("structured changes permit investigation but block delivery; retries require fresh output", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const { there } = await highReady(h)
  const store = openStore(h.home, h.stateDir)
  const start = async axis => h.start(await h.delegate("reviewer", `[review/${axis}] T-1`))
  const a = await start("standards")
  assert.match(await h.taskFile("T-1"), /review_spec: pending/)
  const b = await start("spec")
  assert.match(await h.taskFile("T-1"), /review_spec: running/)
  const submit = (sessionID, issues) => submitTool(store).execute({ task: "T-1", status: "done",
    summary: "Checked", evidence: [], changedFiles: [], issues }, { sessionID })
  await Promise.all([submit(a, []), submit(b, ["Missing invoice total"])])
  await Promise.all([h.idle(there, b), h.idle(there, a)])
  assert.match(await h.status({ task: "T-1" }), /standards=passed.*spec=changes-requested/)
  await h.findings({ task: "T-1", findings: "confirmed", citations: "The invoice includes a total", axis: "spec" })
  await assert.rejects(h.close({ task: "T-1", force: true }), /review\/spec/)
  await h.delegate("worker", "[impl/high] T-1 repair")
  const retry = await start("spec")
  await h.idle(there, retry)
  await h.idle(there, b)
  assert.match(await h.taskFile("T-1"), /review_spec: inconclusive/)
  const failed = await start("spec")
  await h.putState("reports/T-1-spec.md", "Verdict: failed\n")
  await h.idle(there, failed)
  assert.match(await h.taskFile("T-1"), /review_spec: failed/)
})

test("parallel reviews cannot combine different dirty revisions", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const { worktree, there } = await highReady(h)
  const store = openStore(h.home, h.stateDir)
  const read = () => loadTask(store, "T-1")
  const start = async axis => {
    const id = await h.start(await h.delegate("reviewer", `[review/${axis}] T-1`))
    h.world.sessionMessages[id] = [{ role: "assistant", content: "Verdict: passed" }]
    return () => h.idle(there, id)
  }
  const file = path.join(worktree, "new file")
  await writeFile(file, "one")
  const first = await start("standards")
  await writeFile(file, "two")
  const second = await start("spec")
  await second()
  await first()
  assert.equal((await read()).reviewStandards, "stale")
  assert.equal((await read()).reviewSpec, "passed")
  await (await start("standards"))()
  assert.equal((await read()).review, "finished")
  await writeFile(file, "three")
  assert.equal((await read()).review, undefined)
  await assert.rejects(h.findings({ task: "T-1", findings: "none" }), /stale/i)
})

test("tracked edits invalidate single reviews but workflow writes and legacy reads do not", async () => {
  const h = await fullHost({ features: { reviewAxes: false } })
  const { worktree, there } = await highReady(h)
  const store = openStore(worktree, "custom-state")
  const { git } = await import("../src/store/paths.ts")
  const { implementationRevision } = await import("../src/store/revision.ts")
  const source = path.join(worktree, (await git(worktree, "ls-files")).split("\n")[0])
  await writeFile(source, "dirty one")
  const before = await implementationRevision(store, worktree)
  await upsertTask(store, "legacy", { worktree, review: "finished" })
  assert.equal(await implementationRevision(store, worktree), before)
  const child = await h.start(await h.delegate("reviewer", "[review] T-1"))
  await h.idle(there, child)
  const read = () => loadTask(openStore(h.home, h.stateDir), "T-1")
  assert.equal((await read()).review, "finished")
  await writeFile(source, "dirty two")
  assert.equal((await read()).reviewStale, true)
  assert.equal((await loadTask(store, "legacy")).review, "finished")
  await git(worktree, "add", source)
  const staged = await implementationRevision(store, worktree)
  await writeFile(source, "dirty three")
  await git(worktree, "add", source)
  assert.notEqual(await implementationRevision(store, worktree), staged)
})
