import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import plugin from "../src/index.ts"
import { taskGeneration } from "../src/store/history.ts"
import { openStore } from "../src/store/paths.ts"
import { HISTORY_USAGE, taskHistory } from "../src/tools/history.ts"

const task = "billing-fix"

test("history distinguishes archived and active attempts in chronological order", async () => {
  const { left: store } = await independentStores()
  await plantStory(store)
  const text = await taskHistory(store, `${task} limit all`)
  const abandoned = section(text, "Attempt 1")
  const completed = section(text, "Attempt 2")
  const active = section(text, "Attempt 3")
  assert.match(text, /^billing-fix: 3 attempts \(2 archived, 1 active\)\./)
  assert.ok(text.indexOf("Attempt 1") < text.indexOf("Attempt 2") && text.indexOf("Attempt 2") < text.indexOf("Attempt 3"))
  assert.match(abandoned, /archived as abandoned at 2026-01-01T00:00:00\.000Z/)
  assert.match(abandoned, /outcome: Stopped/)
  assert.match(abandoned, /Run cos-aaaaaaaa · impl · worker · routed 2025-12-31T01:00:00\.000Z/)
  const closeLine = abandoned.indexOf("2026-01-01T00:00:00.100Z")
  assert.ok(abandoned.indexOf("created") < abandoned.indexOf("Run cos-aaaaaaaa") && abandoned.indexOf("Run cos-aaaaaaaa") < closeLine)
  assert.doesNotMatch(completed, /abandoned/)
  assert.match(completed, /archived as completed at 2026-02-01T00:00:00\.000Z/)
  assert.match(completed, /Run cos-bbbbbbbb\n/)
  assert.match(completed, /review {2}finished {2}child {2}run cos-bbbbbbbb/)
  assert.match(completed, /2026-02-01T00:00:00\.100Z {2}lifecycle {2}completed/)
  assert.doesNotMatch(active, /completed/)
  assert.match(active, /active \(running, updated 2026-03-01T00:00:00\.000Z\)/)
  assert.match(active, /2026-03-01T00:00:00\.000Z {2}lifecycle {2}created/)
  assert.doesNotMatch(text, /other-task-only/)
})

test("a task file that is still the archived generation stays one attempt", async () => {
  const { left: store } = await independentStores()
  await seedActive(store, task, { status: "done", updated: "2026-03-01T00:00:00.000Z" })
  const { key, revision } = await taskGeneration(store, task)
  await store.save("history", key, archive(task, "completed", "2026-03-01T00:00:00.000Z", revision, "Shipped"))
  await plant(store, event(1, "2026-02-01T00:00:00.000Z", "lifecycle", "created", "chief"))
  await plant(store, event(2, "2026-03-01T00:00:00.100Z", "lifecycle", "completed", "chief", { reasons: ["Shipped"] }))
  const text = await taskHistory(store, task)
  assert.match(text, /^billing-fix: 1 attempt \(1 active\)\./)
  assert.match(text, /archive recorded as completed at 2026-03-01T00:00:00\.000Z/)
  assert.match(text, /outcome: Shipped/)
  assert.match(text, /completed {2}chief/)
  assert.doesNotMatch(text, /Attempt 2/)
})

test("archived-only and active-only tasks both have a history", async () => {
  const archived = (await independentStores()).left
  await archived.save("history", "past", archive(task, "cancelled", "2026-01-01T00:00:00.000Z", "c".repeat(64)))
  const archivedText = await taskHistory(archived, task)
  assert.match(archivedText, /^billing-fix: 1 attempt \(1 archived\)\./)
  assert.match(archivedText, /archived as cancelled at 2026-01-01T00:00:00\.000Z/)
  assert.match(archivedText, /No workflow events\./)

  const active = (await independentStores()).left
  await seedActive(active, task)
  await plant(active, event(1, "2026-03-01T00:00:00.000Z", "routing", "routed", "chief", { runId: "cos-cccccccc" }))
  const activeText = await taskHistory(active, task)
  assert.match(activeText, /^billing-fix: 1 attempt \(1 active\)\./)
  assert.match(activeText, /active \(running, updated 2026-03-01T00:00:00\.000Z\)/)
  assert.match(activeText, /Run cos-cccccccc/)
  assert.doesNotMatch(activeText, /archived/)
})

test("limit, kind, attempt and since shorten a long history", async () => {
  const { left: store } = await independentStores()
  await plantStory(store)
  for (let i = 0; i < 25; i++) {
    const stamp = new Date(Date.UTC(2026, 2, 2, 0, i)).toISOString()
    await plant(store, event(100 + i, stamp, "lifecycle", "updated", "chief", {
      reasons: [`filler ${i}`],
    }))
  }
  const limited = await taskHistory(store, task)
  assert.match(limited, /Showing the latest 20 of 36 events/)
  assert.match(limited, /2 earlier attempts omitted/)
  assert.doesNotMatch(limited, /Attempt 1 —/)
  assert.match(limited, /Attempt 3 —/)
  assert.match(limited, /filler 24/)
  assert.doesNotMatch(limited, /filler 0/)

  const review = await taskHistory(store, `${task} kind review`)
  assert.match(review, /Showing 1 review event/)
  assert.match(review, /Attempt 2 —/)
  assert.match(review, /review {2}finished/)
  assert.doesNotMatch(review, /Attempt 1 —/)
  assert.doesNotMatch(review, /Attempt 3 —/)

  const second = await taskHistory(store, `${task} attempt 2 limit all`)
  assert.match(second, /Attempt 2 —/)
  assert.doesNotMatch(second, /Attempt 1 —/)
  assert.doesNotMatch(second, /Attempt 3 —/)
  assert.match(second, /independent reviewer/)

  const since = await taskHistory(store, `${task} since 2026-02-01 limit all`)
  assert.match(since, /Showing \d+ events since 2026-02-01T00:00:00\.000Z/)
  assert.doesNotMatch(since, /abandoned/)
  assert.match(since, /Attempt 2 —/)
  assert.match(since, /2026-02-01T00:00:00\.100Z/)
  assert.doesNotMatch(since, /2026-01-15/)
  assert.match(since, /Attempt 3 —/)

  assert.match(await taskHistory(store, `${task} attempt 9`), /No attempt 9 for billing-fix\. This task has 3 attempts\./)
  assert.match(await taskHistory(store, `${task} --kind routing`), /Showing 3 routing events/)
})

test("many archives keep the latest attempt sections", async () => {
  const { left: store } = await independentStores()
  for (let n = 1; n <= 25; n++) {
    const day = String(n).padStart(2, "0")
    await store.save("history", `h${day}`, archive("many-tries", "superseded", `2020-01-${day}T00:00:00.000Z`, `${n}`.repeat(64).slice(0, 64)))
  }
  const text = await taskHistory(store, "many-tries")
  assert.match(text, /many-tries: 25 attempts \(25 archived\)\./)
  assert.match(text, /5 earlier attempts omitted/)
  assert.doesNotMatch(text, /Attempt 5 —/)
  assert.match(text, /Attempt 6 —/)
  assert.match(text, /Attempt 25 — Billing — archived as superseded at 2020-01-25T00:00:00\.000Z/)
  const all = await taskHistory(store, "many-tries limit all")
  assert.match(all, /Attempt 1 —/)
  assert.doesNotMatch(all, /omitted/)
})

test("missing tasks and bad arguments are refused without a partial history", async () => {
  const { left: store } = await independentStores()
  assert.equal(await taskHistory(store, task), "No active or archived task for billing-fix. Check the task id.")
  assert.equal(await taskHistory(store, ""), HISTORY_USAGE)
  assert.equal(await taskHistory(store, "../not-a-task"), HISTORY_USAGE)
  assert.match(await taskHistory(store, `${task} limit 0`), /limit must be a positive whole number or all\./)
  assert.match(await taskHistory(store, `${task} limit all limit 2`), /limit was given twice\./)
  assert.match(await taskHistory(store, `${task} colour`), /Unrecognised history option "colour"\./)
  assert.match(await taskHistory(store, `${task} since tomorrow`), /since must be a date or time/)
  assert.match(await taskHistory(store, `${task} attempt 0`), /attempt must be a positive whole number\./)
  assert.match(await taskHistory(store, `${task} kind other`), /kind must be lifecycle, routing, or review\./)
})

test("/chief-history replies for active and archived tasks and does not write", async () => {
  const { home, commands, synthetics } = await boot()
  const store = openStore(home)
  await plantStory(store)
  const before = await snapshot(home)
  await commands["chief-history"].execute({ sessionID: "chief", prompt: { text: `${task} limit all` }, delivery: "steer" })
  assert.deepEqual(await snapshot(home), before)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).text, await taskHistory(store, `${task} limit all`))
  assert.match(synthetics.at(-1).text, /Attempt 1 —[\s\S]*Attempt 2 —[\s\S]*Attempt 3 —/)
  await commands["chief-history"].execute({ sessionID: "chief", prompt: { text: "" }, delivery: "queue" })
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.equal(synthetics.at(-1).text, HISTORY_USAGE)
})

async function boot() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-history-")))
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

async function plantStory(store) {
  await seedActive(store, task)
  await store.save("history", "a".repeat(64), archive(task, "abandoned", "2026-01-01T00:00:00.000Z", "a".repeat(64), "Stopped"))
  await store.save("history", "b".repeat(64), archive(task, "completed", "2026-02-01T00:00:00.000Z", "b".repeat(64)))
  await store.save("runs", "cos-aaaaaaaa", {
    runId: "cos-aaaaaaaa", task, label: "impl", agent: "worker", routedAt: "2025-12-31T01:00:00.000Z",
  })
  const rows = [
    ["2025-12-31T00:00:00.000Z", "lifecycle", "created", "chief", undefined, ["status: unset → \"queued\""]],
    ["2025-12-31T01:00:00.000Z", "routing", "routed", "chief", "cos-aaaaaaaa", ["impl → worker (agent default)"]],
    ["2025-12-31T02:00:00.000Z", "lifecycle", "started", "child", "cos-aaaaaaaa", ["worker accepted impl"]],
    ["2026-01-01T00:00:00.100Z", "lifecycle", "abandoned", "chief", undefined, ["Stopped"]],
    ["2026-01-15T00:00:00.000Z", "lifecycle", "created", "chief", undefined, ["status: unset → \"queued\""]],
    ["2026-01-15T01:00:00.000Z", "routing", "routed", "chief", "cos-bbbbbbbb", ["review → reviewer (agent default)", "independent reviewer"]],
    ["2026-01-15T02:00:00.000Z", "review", "finished", "child", "cos-bbbbbbbb", ["review: passed"]],
    ["2026-02-01T00:00:00.100Z", "lifecycle", "completed", "chief", undefined, ["Archived as completed"]],
    ["2026-03-01T00:00:00.000Z", "lifecycle", "created", "chief", undefined, ["status: unset → \"running\""]],
    ["2026-03-01T01:00:00.000Z", "routing", "routed", "chief", "cos-cccccccc", ["impl → worker (agent default)"]],
    ["2026-03-01T02:00:00.000Z", "lifecycle", "started", "child", "cos-cccccccc", ["worker accepted impl"]],
  ]
  for (let i = 0; i < rows.length; i++) {
    const [timestamp, kind, action, actor, runId, reasons] = rows[i]
    await plant(store, event(i + 1, timestamp, kind, action, actor, { runId, reasons }))
  }
  await plant(store, event(99, "2026-03-01T03:00:00.000Z", "lifecycle", "created", "chief", {
    task: "other-task", reasons: ["other-task-only"],
  }))
}

function section(text, heading) {
  const start = text.indexOf(heading)
  assert.notEqual(start, -1, heading)
  const next = text.indexOf("\n\nAttempt ", start)
  return text.slice(start, next === -1 ? undefined : next)
}

async function seedActive(store, id, { status = "running", updated = "2026-03-01T00:00:00.000Z", title = "Billing" } = {}) {
  await mkdir(store.file("tasks"), { recursive: true })
  await writeFile(store.file("tasks", `${id}.md`), [
    "---",
    `task: ${id}`,
    `title: ${title}`,
    `status: ${status}`,
    `updated: ${updated}`,
    "---",
    "",
    `# ${title}`,
    "",
  ].join("\n"))
}

function archive(id, terminal, closedAt, revision, outcome) {
  return { task: id, title: "Billing", terminal, closedAt, revision, updated: closedAt, ...(outcome ? { outcome } : {}) }
}

function event(n, timestamp, kind, action, actor, extra = {}) {
  return {
    eventId: n.toString(16).padStart(64, "0"),
    timestamp, kind, action, actor, task: extra.task ?? task, reasons: extra.reasons ?? [],
    ...(extra.runId ? { runId: extra.runId } : {}),
  }
}

function plant(store, value) {
  return store.save("events", value.eventId, value)
}
