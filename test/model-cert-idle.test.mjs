import assert from "node:assert/strict"
import path from "node:path"
import { test } from "node:test"
import { cardFlags, cardLines } from "../src/tui/board.ts"
import { resolveConfig } from "../src/config/resolve.ts"
import { sidebarModelOf } from "../src/tui/sidebar.ts"
import { fullHost, PROVIDER } from "./harness.mjs"

test("grouped models.liveCapture and models.strictActual resolve", () => {
  const cfg = resolveConfig({
    models: { liveCapture: true, strictActual: "flag", strictTiers: "off" },
  })
  assert.equal(cfg.liveCapture, true)
  assert.equal(cfg.strictActual, "flag")
  assert.equal(cfg.strictTiers, "off")
})

test("models.strictActual and models.strictTiers default to refuse", () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.strictActual, "refuse")
  assert.equal(cfg.strictTiers, "refuse")
})

test("models.liveCapture defaults on so refuse certifies from model.resolve", () => {
  assert.equal(resolveConfig({}).liveCapture, true)
  assert.equal(resolveConfig({ models: { liveCapture: false } }).liveCapture, false)
})

test("idle records actual model, resolved alias and match on the task", async () => {
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
    modelMeta: { "tier-cheap": { modelID: "claude-haiku-5.5" } },
  })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 certify"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-1"))
  await h.idle(there, child)
  const record = await h.taskFile("T-1")
  assert.match(record, new RegExp(`model: ${PROVIDER}/tier-cheap`))
  assert.match(record, new RegExp(`model_actual: ${PROVIDER}/tier-cheap`))
  assert.match(record, new RegExp(`model_resolved: ${PROVIDER}/claude-haiku-5.5`))
  assert.match(record, /^model_match: match$/m)
})

test("idle prefers assistant message model over session selection", async () => {
  const h = await fullHost({ sizing: false, complexity: false, continuation: false })
  await h.brief("T-2")
  await h.worktree({ task: "T-2", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-2 msg"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  h.world.sessionMessages[child] = [
    { type: "assistant", model: { providerID: PROVIDER, id: "claude-sonnet-5.5" } },
  ]
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-2"))
  await h.idle(there, child)
  const record = await h.taskFile("T-2")
  assert.match(record, new RegExp(`model_actual: ${PROVIDER}/claude-sonnet-5.5`))
  assert.match(record, /^model_match: mismatch$/m)
})

test("default liveCapture registers model.resolve and certifies from it", async () => {
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
  })
  assert.equal(resolveConfig({}).liveCapture, true)
  await h.brief("T-3")
  await h.worktree({ task: "T-3", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-3 live"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  // Bound children run in the worktree instance; capture and idle there share the live map.
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-3"))
  assert.equal(typeof there.hooks["experimental.model.resolve"], "function")
  assert.equal(typeof there.hooks["model.request"], "function")
  await there.hooks["experimental.model.resolve"]({
    sessionID: child,
    agent: "worker",
    kind: "primary",
    model: { providerID: PROVIDER, id: "claude-opus-5.5", variant: "high" },
  })
  await h.idle(there, child)
  const record = await h.taskFile("T-3")
  assert.match(record, new RegExp(`model_actual: ${PROVIDER}/claude-opus-5.5#high`))
  assert.match(record, /^model_match: mismatch$/m)
  await assert.rejects(h.delegate("worker", "[impl/low] T-3 again"), /Model mismatch for T-3/)
})

test("liveCapture off skips model.resolve and still certifies from the session model", async () => {
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
    liveCapture: false,
  })
  await h.brief("T-3b")
  await h.worktree({ task: "T-3b", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-3b off"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-3b"))
  assert.equal(there.hooks["experimental.model.resolve"], undefined)
  await h.idle(there, child)
  const record = await h.taskFile("T-3b")
  assert.match(record, new RegExp(`model_actual: ${PROVIDER}/tier-cheap`))
  assert.match(record, /^model_match: match$/m)
})

test("a missing live capture hook still certifies from the session model", async () => {
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
    liveHookFails: true,
  })
  await h.brief("T-3c")
  await h.worktree({ task: "T-3c", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-3c missing-hook"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-3c"))
  assert.equal(there.hooks["experimental.model.resolve"], undefined)
  await h.idle(there, child)
  const record = await h.taskFile("T-3c")
  assert.match(record, new RegExp(`model_actual: ${PROVIDER}/tier-cheap`))
  assert.match(record, /^model_match: match$/m)
  await h.delegate("worker", "[impl/low] T-3c again")
})

test("a live capture hook that never fires falls back without a false refusal", async () => {
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
  })
  await h.brief("T-3d")
  await h.worktree({ task: "T-3d", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-3d silent"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-3d"))
  assert.equal(typeof there.hooks["experimental.model.resolve"], "function")
  await h.idle(there, child)
  const record = await h.taskFile("T-3d")
  assert.match(record, new RegExp(`model_actual: ${PROVIDER}/tier-cheap`))
  assert.match(record, /^model_match: match$/m)
  await h.delegate("worker", "[impl/low] T-3d again")
})

test("strictActual flag marks needs-decision on mismatch", async () => {
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
    strictActual: "flag",
  })
  await h.brief("T-4")
  await h.worktree({ task: "T-4", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-4 flag"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "claude-sonnet-5.5" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-4"))
  await h.idle(there, child)
  const record = await h.taskFile("T-4")
  assert.match(record, /^status: needs-decision$/m)
  assert.match(record, /^model_match: mismatch$/m)
  assert.match(record, /model mismatch:/)
})

test("strictActual refuse blocks the next routed work on a mismatched task", async () => {
  // Default is refuse; pass it explicitly so the intent of this case stays obvious.
  const h = await fullHost({
    sizing: false,
    complexity: false,
    continuation: false,
    strictActual: "refuse",
  })
  await h.brief("T-5")
  await h.worktree({ task: "T-5", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-5 refuse"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "claude-sonnet-5.5" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-5"))
  await h.idle(there, child)
  await assert.rejects(h.delegate("worker", "[impl/low] T-5 again"), /Model mismatch for T-5/)
})

test("default strictActual refuse blocks without an explicit option", async () => {
  const h = await fullHost({ sizing: false, complexity: false, continuation: false })
  assert.equal(resolveConfig({}).strictActual, "refuse")
  await h.brief("T-7")
  await h.worktree({ task: "T-7", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-7 default-refuse"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "claude-sonnet-5.5" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-7"))
  await h.idle(there, child)
  await assert.rejects(h.delegate("worker", "[impl/low] T-7 again"), /Model mismatch for T-7/)
})

test("board and sidebar surface model mismatch", () => {
  const row = {
    task: "T-9",
    title: "T-9",
    status: "running",
    worktree: "-",
    branch: "feat/x",
    ahead: "1",
    base: "main",
    agent: "worker",
    model: `${PROVIDER}/tier-strong#high`,
    modelActual: `${PROVIDER}/claude-sonnet-5.5`,
    modelResolved: `${PROVIDER}/claude-sonnet-5.5`,
    modelMatch: "mismatch",
  }
  assert.match(cardFlags(row), /model!/)
  assert.ok(cardLines(row).some((line) => line.startsWith("model!")))
  assert.match(sidebarModelOf(row) ?? "", /^!github-copilot\/claude/)
})

test("task_status lists model and match columns", async () => {
  const h = await fullHost({ sizing: false, complexity: false, continuation: false })
  await h.brief("T-6")
  await h.worktree({ task: "T-6", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-6 status"))
  h.world.sessionModels[child] = { providerID: PROVIDER, id: "tier-cheap" }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-6"))
  await h.idle(there, child)
  const out = await h.status({ task: "T-6" })
  assert.match(out, /task\ttitle\tstatus\tagent\tmodel\tmatch\t/)
  assert.match(out, /T-6\t/)
  assert.match(out, /\tmatch\t/)
})
