import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { listTasks, loadTask, statusFrom, titleFromBrief } from "../src/store/tasks.ts"
import { listSessionBriefs, loadSessionBrief } from "../src/store/session-codec.ts"

const recordPath = {
  tasks: store => store.file("sessions", "_unbound", "tasks", "ses_a.md"),
  sessions: store => store.file("sessions", "ses_a", "brief.md"),
  briefs: store => store.file("sessions", "_unbound", "briefs", "ses_a.md"),
  reports: store => store.file("sessions", "_unbound", "reports", "ses_a.md"),
}

for (const [kind, read, absent] of [
  ["tasks", store => loadTask(store, "ses_a"), undefined],
  ["sessions", store => loadSessionBrief(store, "ses_a"), undefined],
  ["briefs", store => titleFromBrief(store, "ses_a"), undefined],
  ["reports", store => statusFrom(store, { task: "ses_a", exists: true }), "queued"],
]) {
  test(`${kind}: only a missing record uses the fallback`, async () => {
    const { left } = await independentStores()
    const path = recordPath[kind](left)
    assert.equal(await read(left), absent)
    await mkdir(path, { recursive: true })
    await assert.rejects(read(left), { code: "EISDIR", path })
  })
}

test("tasks: a failed listing is not an empty directory", async () => {
  const { left } = await independentStores()
  assert.deepEqual(await listTasks(left), [])
  await mkdir(left.file("sessions", "_unbound"), { recursive: true })
  const path = left.file("sessions", "_unbound", "tasks")
  await writeFile(path, "not a directory")
  await assert.rejects(listTasks(left), { code: "ENOTDIR", path })
})

test("sessions: a failed listing is not an empty directory", async () => {
  const { left } = await independentStores()
  assert.deepEqual(await listSessionBriefs(left), [])
  await mkdir(left.file("."), { recursive: true })
  const path = left.file("sessions")
  await writeFile(path, "not a directory")
  await assert.rejects(listSessionBriefs(left), { code: "ENOTDIR", path })
})
