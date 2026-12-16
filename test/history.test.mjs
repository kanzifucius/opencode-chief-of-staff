import assert from "node:assert/strict"
import { test } from "node:test"
import { writeFile, rm } from "node:fs/promises"
import { independentStores } from "./harness.mjs"
import { listTaskHistory } from "../src/store/history.ts"
import { EMPTY_TOKENS } from "../src/store/cost.ts"
import { listTasks, upsertTask } from "../src/store/tasks.ts"
import { closeTask } from "../src/tools/close.ts"
import { taskPath, writeIndex } from "../src/store/layout.ts"
import { mkdir } from "node:fs/promises"

test("history survives cleanup and reused IDs without adding board rows", async () => {
  const { left, right } = await independentStores()
  const task = "T-1"
  const spend = { cost: 1, tokens: EMPTY_TOKENS, sessions: { child: { cost: 1, tokens: EMPTY_TOKENS } } }
  await upsertTask(left, task, { title: "Test", session: "child", status: "done", review: "finished", verify: "pass", spend })
  await closeTask({ closeWikiLine: false }, left, { task })
  const [record] = await listTaskHistory(right, task)
  assert.equal(record.terminal, "completed")
  assert.equal(record.session, "child")
  assert.equal(record.review, "finished")
  assert.deepEqual(record.spend, spend)
  assert.match(record.revision, /^[a-f0-9]{64}$/)
  assert.ok(Date.parse(record.closedAt))
  for (const terminal of [undefined, "cancelled", "superseded"]) {
    const file = left.file("sessions", "_unbound", "tasks", `${task}.md`)
    await mkdir(left.file("sessions", "_unbound", "tasks"), { recursive: true })
    await writeFile(file, "---\ntask: T-1\nstatus: queued\nreview: finished\n---\n# Legacy\n")
    await writeIndex(left, task, "sessions/_unbound")
    await closeTask({ closeWikiLine: false }, left, { task, force: true, terminal })
  }
  assert.deepEqual((await listTaskHistory(right)).map(r => r.terminal).sort(), ["abandoned", "cancelled", "completed", "superseded"])
  assert.deepEqual(await listTasks(right), [])
})

test("refusal creates no history and wiki failure retries preserve the archive", async () => {
  const { left } = await independentStores()
  const task = "retry"
  await upsertTask(left, task, { status: "queued", review: "finished", title: "Retry work" })
  await assert.rejects(closeTask({}, left, { task }), /not done/)
  assert.deepEqual(await listTaskHistory(left), [])
  const wiki = left.file("wiki")
  await writeFile(wiki, "blocked")
  const input = { task, force: true, outcome: "Stopped" }
  await assert.rejects(closeTask({ wikiPath: `${left.stateDir}/wiki` }, left, input))
  const before = await listTaskHistory(left)
  assert.equal(before.length, 1)
  await rm(wiki)
  await closeTask({}, left, input)
  assert.deepEqual(await listTaskHistory(left), before)
})
