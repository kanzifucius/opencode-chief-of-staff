import assert from "node:assert/strict"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { openTask } from "../src/tools/open.ts"
import { loadTask } from "../src/store/tasks.ts"
import { ensureSessionDoc } from "../src/store/session-tools.ts"

const input = { title: "Shared", doneWhen: "`npm test`", ac: "Pass", session: "ses_alloc" }

test("a failed creation releases the original id for another store", async () => {
  const { left, right } = await independentStores()
  await ensureSessionDoc(left, "ses_alloc")
  await assert.rejects(openTask(left, {
    ...input, get seams() { throw Error("patch failed") },
  }), /patch failed/)
  assert.equal((await openTask(right, input)).task, "shared")
})

test("parallel automatic opens preserve each request across stores", async () => {
  const { left, right } = await independentStores()
  await ensureSessionDoc(left, "ses_alloc")
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    openTask(i % 2 ? left : right, { ...input, ac: `Check ${i}` })))
  assert.equal(new Set(results.map(r => r.task)).size, results.length)
  for (const [i, result] of results.entries()) {
    assert.equal((await loadTask(left, result.task)).ac, `Check ${i}`)
  }
})

test("explicit duplicates have one winner and never take a suffix", async () => {
  const { left, right } = await independentStores()
  await ensureSessionDoc(left, "ses_alloc")
  const results = await Promise.allSettled([left, right].map(store => openTask(store, { ...input, task: "chosen" })))
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1)
  assert.match(results.find(r => r.status === "rejected").reason.message, /chosen already exists/)
  assert.equal(await loadTask(left, "chosen-2"), undefined)
})
