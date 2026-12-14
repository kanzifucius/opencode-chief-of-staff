import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { listTasks, loadTask, statusFrom, titleFromBrief } from "../src/store/tasks.ts"
import { listSessionBriefs, loadSessionBrief } from "../src/store/session-codec.ts"

for (const [kind, read, absent] of [
  ["tasks", store => loadTask(store, "ses_a"), undefined],
  ["sessions", store => loadSessionBrief(store, "ses_a"), undefined],
  ["briefs", store => titleFromBrief(store, "ses_a"), undefined],
  ["reports", store => statusFrom(store, { task: "ses_a", exists: true }), "queued"],
]) {
  test(`${kind}: only a missing record uses the fallback`, async () => {
    const { left } = await independentStores()
    const path = left.file(kind, "ses_a.md")
    assert.equal(await read(left), absent)
    await mkdir(path, { recursive: true })
    await assert.rejects(read(left), { code: "EISDIR", path })
  })
}

for (const [kind, list] of [["tasks", listTasks], ["sessions", listSessionBriefs]]) {
  test(`${kind}: a failed listing is not an empty directory`, async () => {
    const { left } = await independentStores()
    assert.deepEqual(await list(left), [])
    await mkdir(left.file("."), { recursive: true })
    const path = left.file(kind)
    await writeFile(path, "not a directory")
    await assert.rejects(list(left), { code: "ENOTDIR", path })
  })
}
