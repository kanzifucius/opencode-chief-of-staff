// Per-task cost counters and the soft budget gate. Stub host only; no routing log, no SQLite.
import assert from "node:assert/strict"
import { access } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import {
  budgetBlocks,
  sessionSpendFrom,
  upsertSessionSpend,
} from "../src/store/cost.ts"
import { fullHost, PROVIDER, routingHost as host } from "./harness.mjs"

const exists = (p) => access(p).then(() => true, () => false)
const known = { cause_known: true, design_choice: false }
const tokens = (input, output) => ({
  input,
  output,
  reasoning: 0,
  cache: { read: 0, write: 0 },
})

test("sessionSpendFrom reads Session.Info cost and tokens", () => {
  const spend = sessionSpendFrom({
    cost: 0.0123,
    tokens: tokens(100, 40),
    location: { directory: "/tmp" },
  })
  assert.equal(spend.cost, 0.0123)
  assert.equal(spend.tokens.input, 100)
  assert.equal(spend.tokens.output, 40)
  assert.equal(sessionSpendFrom({ location: { directory: "/tmp" } }), undefined)
  assert.equal(sessionSpendFrom(undefined), undefined)
})

test("partial host observations preserve omitted counters and accept explicit zero", () => {
  const prior = { cost: 2, tokens: tokens(10, 5) }
  assert.equal(sessionSpendFrom({ cost: null }, prior), undefined)
  assert.deepEqual(sessionSpendFrom(0, prior), { ...prior, cost: 0 })
  assert.deepEqual(sessionSpendFrom({ data: { tokens: { output: 8 } } }, prior), { cost: 2, tokens: tokens(10, 8) })
})

test("upsertSessionSpend replaces a session and sums across children", () => {
  const first = upsertSessionSpend(undefined, "a", { cost: 0.01, tokens: tokens(10, 5) })
  assert.equal(first.cost, 0.01)
  const second = upsertSessionSpend(first, "b", { cost: 0.02, tokens: tokens(20, 10) })
  assert.equal(second.cost, 0.03)
  assert.equal(second.tokens.input, 30)
  const again = upsertSessionSpend(second, "a", { cost: 0.05, tokens: tokens(50, 5) })
  assert.equal(again.cost, 0.07)
  assert.equal(again.tokens.input, 70)
})

test("budgetBlocks profile implement labels and [escalate], and honour budget-ok", () => {
  const spend = { cost: 1.5, tokens: tokens(1, 1), sessions: {} }
  assert.match(budgetBlocks({ label: "impl", description: "[impl] T-1 x", spend, budgetUsd: 1 }), /soft budget/)
  assert.match(budgetBlocks({ label: "impl/low", description: "[impl/low] T-1", spend, budgetUsd: 1 }), /soft budget/)
  assert.match(budgetBlocks({ label: "impl/high", description: "[impl/high] T-1 x", spend, budgetUsd: 1 }), /soft budget/)
  assert.match(budgetBlocks({ label: "escalate", description: "[escalate] T-1", spend, budgetUsd: 1 }), /soft budget/)
  assert.equal(budgetBlocks({ label: "lookup", description: "[lookup] T-1", spend, budgetUsd: 1 }), undefined)
  assert.equal(budgetBlocks({ label: "impl", description: "[impl] T-1 budget-ok", spend, budgetUsd: 1 }), undefined)
  assert.equal(budgetBlocks({ label: "impl", description: "[impl] T-1", spend, budgetUsd: 0 }), undefined)
})

test("idle upserts cumulative cost and tokens onto the task file", async () => {
  const h = await fullHost({ sizing: false, complexity: false })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const child = await h.start(sent)
  h.world.sessionCosts[child] = { cost: 0.012, tokens: tokens(1200, 340) }
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-1"))
  await h.idle(there, child)
  const record = await h.taskFile("T-1")
  assert.match(record, /cost: 0\.012/)
  assert.match(record, /"input":1200/)
  assert.match(record, /"output":340/)
  assert.match(record, new RegExp(`"${child}"`))
  assert.equal(await exists(h.state("routing.jsonl")), false)
  // Re-idle with a higher session total replaces, it does not double-count.
  h.world.sessionCosts[child] = { cost: 0.02, tokens: tokens(1500, 400) }
  await h.idle(there, child)
  const again = await h.taskFile("T-1")
  assert.match(again, /cost: 0\.02/)
  assert.doesNotMatch(again, /cost: 0\.032/)
})

test("a second child session adds to the cumulative spend", async () => {
  const h = await fullHost({ sizing: false, complexity: false })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const first = await h.start(await h.delegate("worker", "[impl/low] T-1 one"))
  h.world.sessionCosts[first] = { cost: 0.01, tokens: tokens(100, 20) }
  const tree = path.join(h.home, "repos/app.wt/T-1")
  const there = await h.boot(tree)
  await h.idle(there, first)
  const second = await h.start(await h.delegate("reviewer", "[review] T-1 check"))
  h.world.sessionCosts[second] = { cost: 0.03, tokens: tokens(200, 50) }
  await h.idle(there, second)
  const record = await h.taskFile("T-1")
  assert.match(record, /cost: 0\.04/)
  assert.match(record, /"input":300/)
  assert.match(record, /"output":70/)
})

test("soft budget blocks implement and [escalate] unless budget-ok", async () => {
  const h = await host({ chiefSelfImpl: false, taskBudgetUsd: 0.05 })
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], cause_known: false, design_choice: false })
  await h.stakes({ task: "T-1", stakes: "low" })
  const { upsertTask } = await import("../src/store/tasks.ts")
  const { openStore } = await import("../src/store/paths.ts")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", {
    spend: {
      cost: 0.06,
      tokens: tokens(1, 1),
      sessions: { prior: { cost: 0.06, tokens: tokens(1, 1) } },
    },
  })
  await assert.rejects(h.delegate("worker", "[impl/high] T-1 x"), /soft budget of \$0\.0500/)
  await assert.rejects(h.delegate("worker", "[escalate] T-1", { child: "ses_1" }), /soft budget/)
  const ok = await h.delegate("worker", "[impl/high] T-1 budget-ok continue")
  assert.equal(ok.model, `${PROVIDER}/tier-mid`)
  assert.match(ok.description, /^\[impl\] T-1/)
  await h.size({ task: "T-2", paths: h.small })
  await upsertTask(store, "T-2", {
    spend: {
      cost: 1,
      tokens: tokens(1, 1),
      sessions: { prior: { cost: 1, tokens: tokens(1, 1) } },
    },
  })
  await assert.rejects(h.delegate("worker", "[impl/low] T-2 x"), /soft budget/)
  const lookup = await h.delegate("scout", "[lookup] T-2 x")
  assert.equal(lookup.model, `${PROVIDER}/tier-cheap`)
})

test("missing host cost leaves the task without spend fields", async () => {
  const h = await fullHost({ sizing: false, complexity: false })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  const there = await h.boot(path.join(h.home, "repos/app.wt/T-1"))
  await h.idle(there, child)
  const record = await h.taskFile("T-1")
  assert.doesNotMatch(record, /^cost:/m)
  assert.doesNotMatch(record, /^spend:/m)
  assert.doesNotMatch(record, /^tokens:/m)
})
