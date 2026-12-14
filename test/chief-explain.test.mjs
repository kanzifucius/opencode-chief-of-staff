import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import plugin from "../src/index.ts"
import { blockerLines, recommendNext, reviewRuleLines } from "../src/policy/explain.ts"
import { modelMismatchFact, routingLines } from "../src/routing/explain.ts"
import { openStore } from "../src/store/paths.ts"
import { renderTask } from "../src/store/task-codec.ts"
import { EXPLAIN_USAGE, taskExplain } from "../src/tools/explain.ts"
import { independentStores } from "./harness.mjs"

const finding = {
  id: "standards:1",
  severity: "mandatory",
  category: "smell",
  location: "src/a.ts:1",
  description: "Mysterious name",
  resolution: "open",
}

test("review rules name the standing gates and the open axis", () => {
  const rules = reviewRuleLines({
    reviewStandards: "changes-requested",
    reviewSpec: "passed",
    reviewStale: true,
    findings: "pending",
    reviewFindings: [finding],
    verify: "fail",
  }, true).join("\n")
  assert.match(rules, /Review is required before close or task_pr/)
  assert.match(rules, /A passing task_verify is required before close or task_pr/)
  assert.match(rules, /features.reviewAxes is on/)
  assert.match(rules, /Pending axes: standards/)
  assert.match(rules, /standards: changes-requested; spec: passed/)
  assert.match(rules, /Review is stale/)
  assert.match(rules, /Resolve mandatory findings standards:1/)
  assert.equal(recommendNext({
    id: "billing-fix",
    archived: false,
    status: "in-review",
    reviewOpen: true,
    reviewSettled: true,
    reviewStarted: true,
    reviewAxes: true,
    pendingAxes: [],
    findings: "pending",
    implement: "Send worker \"[impl] billing-fix\".",
  }), "Call task_findings for billing-fix with confirmed, not-reproduced, or none.")
  assert.equal(recommendNext({
    id: "billing-fix",
    archived: false,
    status: "done",
    reviewStale: true,
    reviewOpen: true,
    reviewAxes: true,
    pendingAxes: ["standards"],
    reviewStarted: true,
    findings: "pending",
    reviewSettled: true,
    mandatory: "Resolve mandatory findings standards:1 with task_findings.",
    verifyRequired: true,
    verify: "fail",
    implement: "Send worker \"[impl] billing-fix\".",
  }), "Repeat the stale review for billing-fix before repair or close.")
  assert.match(blockerLines({
    archived: false,
    edges: [{ id: "invoice-api", state: "pending" }],
  }).join("\n"), /features.frontier is off/)
})

test("routing facts name the session profile, the route cursor, and the next profile", () => {
  const cfg = resolveConfig({}, { warn() {} })
  const advanced = routingLines(cfg, "careful", {
    routeProfile: "economy",
    verify: "fail",
    model: "github-copilot/tier-mid",
    agent: "worker",
    label: "impl",
    tier: "worker",
  }, ["Latest routing event: impl → worker (github-copilot/tier-mid)"])
  const text = advanced.lines.join("\n")
  assert.match(text, /Active profile: careful/)
  assert.match(text, /worker: github-copilot\/tier-strong#high/)
  assert.match(text, /Task route profile: economy/)
  assert.match(text, /The task keeps economy. The session profile is careful/)
  assert.match(text, /The next implement or escalate uses balanced/)
  assert.match(text, /Last route: \[impl\] via worker on github-copilot\/tier-mid role worker/)
  assert.equal(advanced.nextProfile, "balanced")
  assert.equal(advanced.onProfile, "economy")

  const started = routingLines(cfg, "economy", { verify: "fail" })
  assert.match(started.lines.join("\n"), /No route profile is recorded/)
  assert.equal(started.nextProfile, "balanced")

  const last = routingLines(cfg, "balanced", { routeProfile: "careful", verify: "fail" })
  assert.match(last.refusal, /Verify failed on the last profile "careful"/)
  assert.match(last.lines.join("\n"), /Ask the user before sending another implement or escalate/)

  const stayed = routingLines(cfg, "balanced", { routeProfile: "balanced", verify: "fail", profileAdvanced: true })
  assert.match(stayed.lines.join("\n"), /already advanced this task to balanced/)
  assert.equal(stayed.nextProfile, undefined)

  const refused = modelMismatchFact({
    task: "billing-fix", model: "github-copilot/tier-mid", modelActual: "github-copilot/tier-cheap", modelMatch: "mismatch",
  }, "refuse")
  assert.equal(refused.blocks, true)
  assert.match(refused.line, /Model mismatch for billing-fix/)
  const flagged = modelMismatchFact({ task: "billing-fix", modelMatch: "mismatch" }, "flag")
  assert.equal(flagged.blocks, false)
  assert.match(flagged.line, /marks the task needs-decision/)
})

test("/chief-explain shows blockers, review rules, routing facts, and one next action", async () => {
  const { left: store } = await independentStores()
  await store.save("profiles", "chief", { profile: "careful" })
  await seed(store, { task: "invoice-api", title: "Invoice", status: "queued" })
  await seed(store, { task: "tax-fix", title: "Tax", status: "queued" })
  await seed(store, {
    task: "billing-fix",
    title: "Billing",
    status: "running",
    blockedBy: ["invoice-api"],
    reviewStale: true,
    reviewStandards: "changes-requested",
    reviewSpec: "passed",
    findings: "pending",
    reviewFindings: [finding],
    verify: "fail",
    routeProfile: "economy",
    model: "github-copilot/tier-mid",
    agent: "worker",
    label: "impl",
    tier: "worker",
  })
  await store.save("events", "1".padStart(64, "0"), {
    eventId: "1".padStart(64, "0"),
    timestamp: "2026-03-01T01:00:00.000Z",
    kind: "routing",
    action: "routed",
    actor: "chief",
    task: "billing-fix",
    reasons: ["impl → worker (github-copilot/tier-mid)"],
  })
  const text = await taskExplain(config(), store, "billing-fix", "chief")
  assert.match(text, /^billing-fix — Billing: running/)
  assert.match(text, /waiting on invoice-api/)
  assert.match(text, /Ready: invoice-api, tax-fix/)
  assert.match(text, /Review is stale/)
  assert.match(text, /Resolve mandatory findings standards:1/)
  assert.match(text, /features.reviewAxes is on/)
  assert.match(text, /Pending axes: standards/)
  assert.match(text, /Active profile: careful/)
  assert.match(text, /reviewer: github-copilot\/tier-strong/)
  assert.match(text, /Task route profile: economy/)
  assert.match(text, /uses balanced/)
  assert.match(text, /Latest routing event: impl → worker \(github-copilot\/tier-mid\)/)
  assert.match(text, /Next: billing-fix is waiting on invoice-api\. Ready: invoice-api, tax-fix\. Start only a ready task\./)
})

test("a finished task recommends the close check", async () => {
  const { left: store } = await independentStores()
  await seed(store, {
    task: "billing-fix",
    title: "Billing",
    status: "done",
    review: "finished",
    reviewStandards: "passed",
    reviewSpec: "passed",
    findings: "none",
    verify: "pass",
    ac: "saves",
  })
  const text = await taskExplain(config(), store, "billing-fix", "chief")
  assert.match(text, /No blockedBy edges/)
  assert.match(text, /Review is finished/)
  assert.match(text, /verify: pass/)
  assert.match(text, /Active profile: balanced/)
  assert.match(text, /No route profile is recorded/)
  assert.match(text, /Next: Run \/chief-check billing-fix before \/chief-close billing-fix\./)
})

test("open edges do not refuse work when the frontier gate is off", async () => {
  const { left: store } = await independentStores()
  await seed(store, { task: "invoice-api", title: "Invoice", status: "queued" })
  await seed(store, { task: "billing-fix", title: "Billing", status: "queued", blockedBy: ["invoice-api"] })
  const text = await taskExplain(config({
    features: { frontier: false, sizing: false, complexity: false, prototype: false, bugLoop: false },
  }), store, "billing-fix", "chief")
  assert.match(text, /blockedBy records invoice-api\. features.frontier is off/)
  assert.match(text, /Next: Send worker "\[impl\] billing-fix"\./)
  assert.doesNotMatch(text, /Start only a ready task/)
})

test("a failed verify names the next profile, and the last profile asks the user", async () => {
  const { left: store } = await independentStores()
  const quiet = { features: { sizing: false, complexity: false, prototype: false, bugLoop: false } }
  await seed(store, { task: "billing-fix", title: "Billing", status: "running", verify: "fail", routeProfile: "economy" })
  const advanced = await taskExplain(config(quiet), store, "billing-fix", "chief")
  assert.match(advanced, /Task route profile: economy/)
  assert.match(advanced, /Next: Send worker "\[impl\] billing-fix"\. The next implement or escalate uses balanced\./)

  await seed(store, { task: "billing-fix", title: "Billing", status: "running", verify: "fail", routeProfile: "careful" })
  const last = await taskExplain(config(quiet), store, "billing-fix", "chief")
  assert.match(last, /Next: Verify failed on the last profile "careful"\. Ask the user before sending another implement or escalate\./)
})

test("install, model mismatch, and budget use the existing refusal", async () => {
  const { left: store } = await independentStores()
  const quiet = { features: { sizing: false, complexity: false, prototype: false, bugLoop: false } }
  await seed(store, { task: "install-fix", title: "Install", status: "running", install: "fail" })
  assert.match(await taskExplain(config(quiet), store, "install-fix", "chief"), /Next: Dependency install for install-fix failed/)

  await seed(store, {
    task: "model-fix",
    title: "Model",
    status: "running",
    model: "github-copilot/tier-mid",
    modelActual: "github-copilot/tier-cheap",
    modelMatch: "mismatch",
  })
  assert.match(await taskExplain(config(quiet), store, "model-fix", "chief"), /Next: Model mismatch for model-fix/)

  await seed(store, {
    task: "budget-fix",
    title: "Budget",
    status: "running",
    spend: { cost: 2, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, sessions: {} },
  })
  const budget = await taskExplain(config({ ...quiet, budget: { taskUsd: 1 } }), store, "budget-fix", "chief")
  assert.match(budget, /soft budget/)
  assert.match(budget, /Next: Task spend \$2\.0000 exceeds the soft budget/)
})

test("one review is the next action when review axes are off", async () => {
  const { left: store } = await independentStores()
  await seed(store, { task: "billing-fix", title: "Billing", status: "in-review" })
  const text = await taskExplain(config({ features: { reviewAxes: false } }), store, "billing-fix", "chief")
  assert.match(text, /features.reviewAxes is off. Send \[review\]/)
  assert.match(text, /Next: Send \[review\] billing-fix\./)
})

test("an archived task keeps its review facts and an active file wins", async () => {
  const { left: store } = await independentStores()
  await store.save("history", "past", {
    task: "billing-fix",
    title: "Billing",
    terminal: "completed",
    closedAt: "2026-02-01T00:00:00.000Z",
    revision: "a".repeat(64),
    updated: "2026-02-01T00:00:00.000Z",
    review: "finished",
    findings: "none",
    verify: "pass",
    ac: "saves",
  })
  await store.save("events", "2".padStart(64, "0"), {
    eventId: "2".padStart(64, "0"),
    timestamp: "2026-01-15T01:00:00.000Z",
    kind: "routing",
    action: "routed",
    actor: "chief",
    task: "billing-fix",
    reasons: ["review → reviewer (github-copilot/tier-strong#high)"],
  })
  const archived = await taskExplain(config(), store, "billing-fix", "chief")
  assert.match(archived, /billing-fix — Billing: archived \(completed\)/)
  assert.match(archived, /No active record, so blockedBy is not checked/)
  assert.match(archived, /Review is finished/)
  assert.match(archived, /The archive does not store a route profile/)
  assert.match(archived, /Latest routing event: review → reviewer/)
  assert.match(archived, /Next: Already archived; no further action/)

  await seed(store, { task: "billing-fix", title: "Billing", status: "running" })
  const live = await taskExplain(config(), store, "billing-fix", "chief")
  assert.match(live, /billing-fix — Billing: running/)
  assert.doesNotMatch(live, /archived/)
})

test("missing tasks and extra arguments are refused", async () => {
  const { left: store } = await independentStores()
  assert.equal(await taskExplain(config(), store, "billing-fix", "chief"), "No active or archived task for billing-fix. Check the task id.")
  assert.equal(await taskExplain(config(), store, "", "chief"), EXPLAIN_USAGE)
  assert.equal(await taskExplain(config(), store, "../not-a-task", "chief"), EXPLAIN_USAGE)
  assert.equal(await taskExplain(config(), store, "billing-fix extra", "chief"), EXPLAIN_USAGE)
})

test("/chief-explain replies and does not write", async () => {
  const { home, commands, synthetics } = await boot()
  const store = openStore(home)
  await seed(store, { task: "billing-fix", title: "Billing", status: "queued" })
  const before = await snapshot(home)
  await commands["chief-explain"].execute({ sessionID: "chief", prompt: { text: "billing-fix" }, delivery: "steer" })
  assert.deepEqual(await snapshot(home), before)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).text, await taskExplain(config(), store, "billing-fix", "chief"))
  assert.match(synthetics.at(-1).text, /Blockers:[\s\S]*Review rules:[\s\S]*Routing:[\s\S]*\nNext: /)
  await commands["chief-explain"].execute({ sessionID: "chief", prompt: { text: "" }, delivery: "queue" })
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.equal(synthetics.at(-1).text, EXPLAIN_USAGE)
})

function config(options = {}) {
  return resolveConfig(options, { warn() {} })
}

async function seed(store, file) {
  const task = {
    status: "queued",
    updated: "2026-03-01T00:00:00.000Z",
    body: `# ${file.title || file.task}\n`,
    ...file,
  }
  await mkdir(store.file("tasks"), { recursive: true })
  await writeFile(store.file("tasks", `${task.task}.md`), renderTask(task))
}

async function boot() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-explain-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  await plugin.setup({
    location: { directory: home },
    options: {},
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) => edit({ update: () => {}, default: () => {} }),
    },
    tool: { transform: async () => {}, hook: async () => {} },
    command: { transform: async (edit) => edit({ add: (command) => { commands[command.name] = command } }) },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      update: async () => {},
      synthetic: async (input) => { synthetics.push(input) },
      form: { create: async () => ({ id: "frm" }), get: async () => ({ state: { status: "answered", answer: {} } }) },
    },
  })
  return { home, commands, synthetics }
}

async function snapshot(home) {
  const entries = await readdir(home, { recursive: true, withFileTypes: true })
  return Promise.all(entries.map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name)
    return [file, entry.isFile() && await readFile(file)]
  }))
}
