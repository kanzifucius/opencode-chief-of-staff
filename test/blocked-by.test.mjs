// blockedBy is stored on the task and shown. It does not refuse implement.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { cardLines, groupColumns, taskRows } from "../src/tui/board.ts"
import { buildSidebarModel } from "../src/tui/sidebar.ts"
import { loadSessionBrief } from "../src/store/sessions.ts"
import { openStore } from "../src/store/paths.ts"
import { loadTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

const doneWhen = "`npm test`"
const ac = "WHEN the task is done, the system SHALL pass its checks."

async function readyBrief(h, session) {
  await h.briefEnsure({ title: "Edges", session })
  const raw = await readFile(await h.located(`sessions/${session}.md`), "utf8")
  await h.putState(
    `sessions/${session}.md`,
    raw.replace(/^Goal:.*$/m, "Goal: ship the edge").replace(/^Scope:.*$/m, "Scope: task records"),
  )
}

test("task_open stores blockedBy and status, board, sidebar and the checklist show it", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await readyBrief(h, "ses_edges")
  await h.open({ title: "First", task: "edge-a", session: "ses_edges", doneWhen, ac })
  const opened = await h.open({
    title: "Second",
    task: "edge-b",
    session: "ses_edges",
    doneWhen,
    ac,
    blockedBy: ["edge-a"],
  })
  assert.match(opened, /Opened edge-b/)
  const file = await loadTask(openStore(h.home, h.stateDir), "edge-b")
  assert.deepEqual(file.blockedBy, ["edge-a"])
  assert.equal(file.status, "queued")
  assert.match(await h.taskFile("edge-b"), /^blocked_by: \["edge-a"\]$/m)

  const status = await h.status({})
  assert.match(status, /edge-b\tSecond\tqueued\t/)
  assert.match(status, /blocked_by=edge-a/)
  assert.match(status, /Ready: edge-a/)
  assert.doesNotMatch(status, /Ready:.*edge-b/)

  const rows = await taskRows(openStore(h.home, h.stateDir))
  const row = rows.find((item) => item.task === "edge-b")
  assert.deepEqual(row.blockedBy, ["edge-a"])
  assert.equal(row.ready, false)
  assert.equal(row.status, "queued")
  assert.match(cardLines(row).join("\n"), /waiting · blocked by edge-a/)
  const columns = groupColumns(rows)
  assert.equal(columns.find((column) => column.id === "queued").rows.some((item) => item.task === "edge-b"), true)
  assert.equal(columns.find((column) => column.id === "blocked").rows.length, 0)

  const brief = await loadSessionBrief(openStore(h.home, h.stateDir), "ses_edges")
  const entry = brief.tasks.find((item) => item.id === "edge-b")
  assert.deepEqual(entry.blockedBy, ["edge-a"])
  assert.match(await readFile(await h.located("sessions/ses_edges.md"), "utf8"), /blocked by: edge-a/)

  const sidebar = buildSidebarModel({
    sessionID: "ses_edges",
    brief,
    rows,
    sections: [],
  })
  const line = sidebar.tasks.find((item) => item.id === "edge-b")
  assert.deepEqual(line.blockedBy, ["edge-a"])
  assert.equal(line.ready, false)
  assert.equal(line.status, "queued")
})

test("an unknown blocker, another brief, and a cycle are refused; implement still starts", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await readyBrief(h, "ses_one")
  await readyBrief(h, "ses_two")
  await h.open({ title: "One", task: "one-a", session: "ses_one", doneWhen, ac })
  await h.open({ title: "Two", task: "two-a", session: "ses_two", doneWhen, ac })

  await assert.rejects(
    () => h.open({ title: "Missing", task: "one-b", session: "ses_one", doneWhen, ac, blockedBy: ["no-such"] }),
    /no task record/,
  )
  await assert.rejects(
    () => h.open({ title: "Other", task: "one-c", session: "ses_one", doneWhen, ac, blockedBy: ["two-a"] }),
    /not on session brief ses_one/,
  )
  await assert.rejects(
    () => h.open({ title: "Shape", task: "one-d", session: "ses_one", doneWhen, ac, blockedBy: "one-a" }),
    /blockedBy must be a list/,
  )

  await h.putState(
    "tasks/cycle-a.md",
    "---\nstatus: queued\nbrief_session: ses_one\nblocked_by: [\"cycle-b\"]\ntitle: Cycle A\n---\n# Cycle A\n",
  )
  await h.putState(
    "tasks/cycle-b.md",
    "---\nstatus: queued\nbrief_session: ses_one\nblocked_by: [\"cycle-a\"]\ntitle: Cycle B\n---\n# Cycle B\n",
  )
  await assert.rejects(
    () => h.open({ title: "Into cycle", task: "cycle-c", session: "ses_one", doneWhen, ac, blockedBy: ["cycle-a"] }),
    /would cycle/,
  )

  await h.open({ title: "Wait", task: "one-wait", session: "ses_one", doneWhen, ac, blockedBy: ["one-a"] })
  const sent = await h.delegate("worker", "[impl/low] one-wait x")
  assert.match(sent.prompt, /one-wait/)

  const text = await h.taskFile("one-wait")
  await h.putState("tasks/one-wait.md", text.replace(/^status: .+$/m, "status: blocked"))
  const rows = await taskRows(openStore(h.home, h.stateDir))
  const columns = groupColumns(rows)
  assert.equal(columns.find((column) => column.id === "blocked").rows.some((item) => item.task === "one-wait"), true)
  assert.match(await h.taskFile("one-wait"), /^blocked_by: \["one-a"\]$/m)
})

test("a done blocker leaves the dependent ready, and a task with no blockedBy stays ready", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await readyBrief(h, "ses_done")
  await h.open({ title: "Base", task: "done-a", session: "ses_done", doneWhen, ac })
  await h.open({ title: "Next", task: "done-b", session: "ses_done", doneWhen, ac, blockedBy: ["done-a"] })
  const before = await h.status({})
  assert.match(before, /Ready: done-a/)
  assert.doesNotMatch(before, /Ready:.*done-b/)

  const text = await h.taskFile("done-a")
  await h.putState("tasks/done-a.md", text.replace(/^status: .+$/m, "status: done"))
  const after = await h.status({})
  assert.match(after, /Ready: .*done-b/)
  const rows = await taskRows(openStore(h.home, h.stateDir))
  assert.equal(rows.find((item) => item.task === "done-b").ready, true)
  assert.equal(rows.find((item) => item.task === "done-a").blockedBy, undefined)
})


test("history, reused IDs and forced close agree across open, status and board", async () => {
  const h = await fullHost({ features: { frontier: true, worktrees: false } })
  const store = openStore(h.home, h.stateDir)
  const { upsertTask } = await import("../src/store/tasks.ts")
  const { closeTask } = await import("../src/tools/close.ts")
  const session = "ses_history"
  await readyBrief(h, session)
  const base = { briefSession: session, verify: "pass", review: "finished", title: "Base" }
  const cfg = { frontier: true, closeWikiLine: false }
  await upsertTask(store, "base", { ...base, status: "done" })
  await closeTask(cfg, store, { task: "base" })
  assert.match(await h.status({ task: "base" }), /completed/)
  const input = { title: "Next", session, doneWhen, ac, blockedBy: ["base"] }
  await h.open({ ...input, task: "next" })
  const row = async () => (await taskRows(store)).find(r => r.task === "next")
  assert.equal((await row()).ready, true)
  assert.match(await h.status({}), /Ready: next/)
  for (const terminal of [undefined, "cancelled", "superseded"]) {
    await upsertTask(store, "base", { ...base, status: "queued" })
    assert.equal((await row()).ready, false)
    const result = await closeTask(cfg, store, { task: "base", force: true, terminal })
    assert.doesNotMatch(result.notes.join(" "), /Ready now/)
    const state = terminal ?? "abandoned"
    assert.equal((await row()).ready, false)
    assert.match(cardLines(await row()).join(" "), new RegExp(state))
    assert.match(await h.status({}), new RegExp(`base:${state}`))
    await assert.rejects(h.open({ ...input, task: "another" }), new RegExp(state))
  }
})
