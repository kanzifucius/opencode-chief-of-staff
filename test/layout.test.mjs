// Session-folder layout: index lookup, unbound tasks, archive on session_close, and flat-store migration.
import { findSessionDoc } from "../src/store/session-codec.ts"
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { fullHost } from "./harness.mjs"

const exists = (file) => readFile(file).then(() => true, () => false)

test("a bound task and its files live in the doc folder, and no index folder is written", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Layout sprint", session: "ses_layout" })
  await h.open({
    title: "Layout task",
    task: "layout-task",
    session: "ses_layout",
    doneWhen: "`npm test`",
    ac: "WHEN the layout is read, the system SHALL find the task by its session.",
  })
  assert.equal(await exists(h.state("index")), false)
  assert.equal(await exists(h.state("sessions", "ses_layout", "tasks", "layout-task.md")), true)
  assert.equal(await exists(h.state("sessions", "ses_layout", "spec.md")), true)
})

test("task_open starts a session for a chat with none and puts the task in its folder", async () => {
  const h = await fullHost()
  const result = await h.tools.task_open.execute({
    title: "Fresh task",
    task: "fresh-task",
    doneWhen: "`npm test`",
    ac: "WHEN a chat has no session, the system SHALL start one.",
  }, { sessionID: "ses_fresh" })
  assert.match(result.content, /Opened fresh-task on session ses_fresh/)
  assert.equal(await exists(h.state("sessions", "ses_fresh", "tasks", "fresh-task.md")), true)
  assert.equal(await exists(h.state("sessions", "ses_fresh", "spec.md")), true)
  assert.equal(await exists(h.state("sessions", "_unbound")), false)
})

test("task_open with no chat and no session id is refused", async () => {
  const h = await fullHost()
  await assert.rejects(
    () => h.tools.task_open.execute({
      title: "Nowhere", task: "nowhere", doneWhen: "`npm test`", ac: "WHEN x, the system SHALL y.",
    }),
    /needs a session/,
  )
  assert.equal(await exists(h.state("sessions", "_unbound")), false)
})

test("session_close moves the doc folder to archive and keeps the closed doc", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Close sprint", session: "ses_archive" })
  await h.open({
    title: "Archive task",
    task: "archive-task",
    session: "ses_archive",
    doneWhen: "`npm test`",
    ac: "WHEN the doc closes, the system SHALL archive its folder.",
  })
  const store = openStore(h.home, h.stateDir)
  const { upsertTask } = await import("./folder-fixture.mjs")
  await upsertTask(store, "archive-task", { status: "done", findings: "none", review: "finished", verify: "pass" })
  await h.close({ task: "archive-task", outcome: "Done" })
  const closed = await h.sessionClose({ session: "ses_archive", retroNone: "layout test" })
  assert.match(closed, /Archived session ses_archive/)
  assert.equal(await exists(h.state("sessions", "ses_archive", "spec.md")), false)
  assert.equal((await findSessionDoc(store, "ses_archive")).status, "closed")
  assert.doesNotMatch(await readFile(h.state("archive", "ses_archive", "spec.md"), "utf8"), /^---/m)
})

test("moving task foo leaves the reports of foo-2 alone", async () => {
  const { folderPath, moveTaskFiles } = await import("../src/store/layout.ts")
  const h = await fullHost()
  const store = openStore(h.home, h.stateDir)
  await mkdir(folderPath(store, "sessions/source", "reports"), { recursive: true })
  for (const name of ["foo.md", "foo-standards.md", "foo-2.md", "foo-2-spec.md"]) {
    await writeFile(folderPath(store, "sessions/source", "reports", name), "x")
  }
  await moveTaskFiles(store, "foo", "sessions/source", "sessions/other")
  const there = (name) => exists(folderPath(store, "sessions/other", "reports", name))
  assert.equal(await there("foo.md"), true)
  assert.equal(await there("foo-standards.md"), true)
  assert.equal(await there("foo-2.md"), false)
  assert.equal(await there("foo-2-spec.md"), false)
})

test("folderForDoc refuses unsafe refs", async () => {
  const { folderForDoc } = await import("../src/store/layout.ts")
  const h = await fullHost()
  const store = openStore(h.home, h.stateDir)
  for (const ref of ["../x", "a/b", "a\\b", ".hidden", ".."]) {
    await assert.rejects(() => folderForDoc(store, ref), /not a usable session key/)
  }
})
