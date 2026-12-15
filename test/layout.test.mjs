// Session-folder layout: index lookup, unbound tasks, archive on brief_close, and flat-store migration.
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { fullHost } from "./harness.mjs"

const exists = (file) => readFile(file).then(() => true, () => false)

test("a bound task and its files live in the brief folder, and the index names that folder", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Layout sprint", session: "ses_layout" })
  await h.open({
    title: "Layout task",
    task: "layout-task",
    session: "ses_layout",
    doneWhen: "`npm test`",
    ac: "WHEN the layout is read, the system SHALL find the task by its index.",
  })
  assert.equal(await readFile(h.state("index", "layout-task"), "utf8"), "sessions/ses_layout\n")
  assert.equal(await exists(h.state("sessions", "ses_layout", "tasks", "layout-task.md")), true)
  assert.equal(await exists(h.state("sessions", "ses_layout", "brief.md")), true)
})

test("task_open without a session writes the unbound folder", async () => {
  const h = await fullHost()
  await h.open({
    title: "Unbound task",
    task: "unbound-task",
    doneWhen: "`npm test`",
    ac: "WHEN no brief is named, the system SHALL keep the task unbound.",
  })
  assert.equal(await readFile(h.state("index", "unbound-task"), "utf8"), "sessions/_unbound\n")
  assert.equal(await exists(h.state("sessions", "_unbound", "tasks", "unbound-task.md")), true)
})

test("brief_close moves the brief folder to archive and keeps the closed brief", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Close sprint", session: "ses_archive" })
  await h.open({
    title: "Archive task",
    task: "archive-task",
    session: "ses_archive",
    doneWhen: "`npm test`",
    ac: "WHEN the brief closes, the system SHALL archive its folder.",
  })
  const store = openStore(h.home, h.stateDir)
  const { upsertTask } = await import("../src/store/tasks.ts")
  await upsertTask(store, "archive-task", { status: "done", findings: "none", review: "finished", verify: "pass" })
  await h.close({ task: "archive-task", outcome: "Done" })
  await h.briefRetro({ session: "ses_archive", none: true, reason: "layout test" })
  const closed = await h.briefClose({ session: "ses_archive" })
  assert.match(closed, /Archived session brief ses_archive/)
  assert.equal(await exists(h.state("sessions", "ses_archive", "brief.md")), false)
  assert.match(await readFile(h.state("archive", "ses_archive", "brief.md"), "utf8"), /^status: closed$/m)
})

test("moving task foo leaves the reports of foo-2 alone", async () => {
  const { folderPath, moveTaskFiles, writeIndex } = await import("../src/store/layout.ts")
  const h = await fullHost()
  const store = openStore(h.home, h.stateDir)
  await mkdir(folderPath(store, "sessions/_unbound", "reports"), { recursive: true })
  for (const name of ["foo.md", "foo-standards.md", "foo-2.md", "foo-2-spec.md"]) {
    await writeFile(folderPath(store, "sessions/_unbound", "reports", name), "x")
  }
  await writeIndex(store, "foo", "sessions/_unbound")
  await moveTaskFiles(store, "foo", "sessions/other")
  const there = (name) => exists(folderPath(store, "sessions/other", "reports", name))
  assert.equal(await there("foo.md"), true)
  assert.equal(await there("foo-standards.md"), true)
  assert.equal(await there("foo-2.md"), false)
  assert.equal(await there("foo-2-spec.md"), false)
})

test("folderForBrief refuses unsafe refs", async () => {
  const { folderForBrief, UNBOUND_FOLDER } = await import("../src/store/layout.ts")
  const h = await fullHost()
  const store = openStore(h.home, h.stateDir)
  for (const ref of ["../x", "a/b", "a\\b", ".hidden", ".."]) {
    assert.equal(await folderForBrief(store, ref), UNBOUND_FOLDER)
  }
})
