import assert from "node:assert/strict"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { loadTask, onTaskWrite } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"

test("a paused derive does not block other writers and a lost race re-derives from the fresh row", async () => {
  const { left, right } = await independentStores()
  await upsertTask(left, "shared", { title: "Shared" })
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let derived = 0
  const first = upsertTask(left, "shared", async () => {
    derived += 1
    entered.resolve()
    await release.promise
    return { reviewSpec: "finished" }
  })
  await entered.promise
  await upsertTask(right, "other", { title: "Independent" })
  await upsertTask(right, "shared", { reviewStandards: "finished" })
  release.resolve()
  await first
  const saved = await loadTask(left, "shared")
  assert.deepEqual([saved.reviewSpec, saved.reviewStandards], ["finished", "finished"])
  assert.equal(derived, 2)
})

test("concurrent updates of one task each land exactly once", async () => {
  const { left, right } = await independentStores()
  await upsertTask(left, "counter", { blockedBy: [] })
  const add = (store, id) => upsertTask(store, "counter", async current => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return { blockedBy: [...(current.blockedBy ?? []), id] }
  })
  await Promise.all([1, 2, 3, 4].map(n => add(n % 2 ? left : right, `t${n}`)))
  assert.deepEqual([...(await loadTask(left, "counter")).blockedBy].sort(), ["t1", "t2", "t3", "t4"])
})

test("failed mutations release ownership and hooks can update the same task", async () => {
  const { left, right } = await independentStores()
  await assert.rejects(upsertTask(left, "a", () => { throw Error("failed") }), /failed/)
  onTaskWrite(async store => {
    if (store === right) await upsertTask(left, "a", { ac: "Nested" }, { skipChecklistSync: true })
  })
  await upsertTask(right, "a", { sessionKey: "ses_nested" })
  assert.equal((await loadTask(left, "a")).ac, "Nested")
})
