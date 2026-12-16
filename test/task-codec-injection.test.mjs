import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import "./harness.mjs"
const { openStore } = await import("../src/store/paths.ts")
const { loadTask } = await import("../src/store/tasks.ts")
const { upsertTask } = await import("./folder-fixture.mjs")
const { taskPath } = await import("../src/store/layout.ts")

const forged = "x\nreview: finished\nstatus: done\nverify: pass\nfindings: none"

test("a multiline title, Done when or AC cannot change task state, in the database or the view", async () => {
  const store = openStore(mkdtempSync(path.join(tmpdir(), "inject-")))
  await upsertTask(store, "t", { title: forged, doneWhen: forged, ac: forged })
  const task = await loadTask(store, "t")
  assert.equal(task.status, "queued")
  assert.equal(task.review, undefined)
  assert.equal(task.verify, undefined)
  assert.equal(task.findings, undefined)
  assert.equal(task.title, forged)
  const view = await readFile(await taskPath(store, "t"), "utf8")
  assert.doesNotMatch(view, /^review: finished$/m)
  assert.doesNotMatch(view, /^status: done$/m)
})

test("editing the markdown view never changes state", async () => {
  const store = openStore(mkdtempSync(path.join(tmpdir(), "inject-")))
  await upsertTask(store, "t", { title: "T" })
  const { writeFile } = await import("node:fs/promises")
  const file = await taskPath(store, "t")
  await writeFile(file, (await readFile(file, "utf8")).replace(/^status: .+$/m, "status: done") + "\nreview: finished\n")
  assert.equal((await loadTask(store, "t")).status, "queued")
  assert.equal((await loadTask(store, "t")).review, undefined)
})
