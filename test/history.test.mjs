import assert from "node:assert/strict"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { listTaskHistory } from "../src/store/history.ts"
import { EMPTY_TOKENS } from "../src/store/cost.ts"
import { listTasks } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { closeTask } from "../src/tools/close.ts"

test("history survives cleanup and reused IDs without adding board rows", async () => {
  const { left, right } = await independentStores()
  const task = "T-1"
  const spend = { cost: 1, tokens: EMPTY_TOKENS, sessions: { child: { cost: 1, tokens: EMPTY_TOKENS } } }
  await upsertTask(left, task, { title: "Test", session: "child", status: "done", review: "finished", verify: "pass", spend })
  await closeTask({}, left, { task })
  const [record] = await listTaskHistory(right, task)
  assert.equal(record.terminal, "completed")
  assert.equal(record.session, "child")
  assert.equal(record.review, "finished")
  assert.deepEqual(record.spend, spend)
  assert.match(record.revision, /^[a-f0-9]{64}$/)
  assert.ok(Date.parse(record.closedAt))
  for (const terminal of [undefined, "cancelled", "superseded"]) {
    await upsertTask(left, task, { title: "Legacy", status: "queued", review: "finished" })
    await closeTask({}, left, { task, force: true, terminal })
  }
  assert.deepEqual((await listTaskHistory(right)).map(r => r.terminal).sort(), ["abandoned", "cancelled", "completed", "superseded"])
  assert.deepEqual(await listTasks(right), [])
})

test("refusal creates no history and a retried close keeps the archive", async () => {
  const { left } = await independentStores()
  const task = "retry"
  await upsertTask(left, task, { status: "queued", review: "finished", title: "Retry work", doneWhen: "npm test", prUrl: "https://example.test/pr/1" })
  await assert.rejects(closeTask({}, left, { task }), /not done/)
  assert.deepEqual(await listTaskHistory(left), [])
  const input = { task, force: true, outcome: "Stopped" }
  await closeTask({}, left, input)
  const [record] = await listTaskHistory(left)
  assert.equal(record.title, "Retry work")
  assert.equal(record.doneWhen, "npm test")
  assert.equal(record.outcome, "Stopped")
  assert.equal(record.prUrl, "https://example.test/pr/1")
})
