import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { loadTask, onTaskWrite, upsertTask } from "../src/store/tasks.ts"

test("a paused mutation excludes other processes only on its task", async () => {
  const { left, right } = await independentStores()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const first = upsertTask(left, "shared", async () => {
    entered.resolve()
    await release.promise
    return { reviewSpec: "finished" }
  })
  await entered.promise
  let second
  try {
    await upsertTask(right, "other", { title: "Independent" })
    await assert.rejects(promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
      import { upsertTask } from './src/store/tasks.ts'
      import path from 'node:path'
      const store = { file: (_, ...parts) => path.join(process.argv[1], ...parts) }
      await upsertTask(store, 'shared', { title: 'Blocked' })
    `, left.file("tasks")]), /Timed out waiting for task lock/)
    second = upsertTask(right, "shared", latest => ({
      reviewStandards: "finished", review: latest?.reviewSpec,
    }))
    await upsertTask(right, "other", { status: "running" })
  } finally {
    release.resolve()
    await first
  }
  await second
  const saved = await loadTask(left, "shared")
  assert.deepEqual([saved.reviewSpec, saved.reviewStandards, saved.review], Array(3).fill("finished"))
})

test("failed mutations release ownership and hooks can update the same task", async () => {
  const { left, right } = await independentStores()
  await assert.rejects(upsertTask(left, "a", () => { throw Error("failed") }), /failed/)
  onTaskWrite(async store => {
    if (store === right) await upsertTask(left, "a", { ac: "Nested" }, { skipChecklistSync: true })
  })
  await upsertTask(right, "a", { briefSession: "ses_nested" })
  assert.equal((await loadTask(left, "a")).ac, "Nested")
})
