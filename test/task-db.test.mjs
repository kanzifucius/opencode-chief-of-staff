import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import "./harness.mjs"
const { openChiefDb } = await import("../src/store/db.ts")
const db = await import("../src/store/task-db.ts")

function open() {
  return openChiefDb(path.join(mkdtempSync(path.join(tmpdir(), "task-db-")), "chief.sqlite"))
}
const base = (task, extra = {}) => db.normalizeTask({ task, status: "queued", updated: "now", ...extra })

test("create, read and list typed task state", () => {
  const conn = open()
  assert.equal(db.dbInsertTask(conn, base("b", { title: "B", blockedBy: ["a", " a ", ""], prNumber: 7, prDraft: false, reviewStale: true,
    seams: [{ name: "s", catches: "c", misses: "m" }], verify: "pass" })), true)
  assert.equal(db.dbInsertTask(conn, base("b")), false)
  db.dbInsertTask(conn, base("a"))
  const got = db.dbGetTask(conn, "b").file
  assert.deepEqual(got.blockedBy, ["a"])
  assert.equal(got.prNumber, 7)
  assert.equal(got.prDraft, false)
  assert.equal(got.reviewStale, true)
  assert.equal(got.verify, "pass")
  assert.equal(got.seams[0].name, "s")
  assert.deepEqual(db.dbListTasks(conn).map(file => file.task), ["a", "b"])
})

test("an update on a stale revision is refused", () => {
  const conn = open()
  db.dbInsertTask(conn, base("t"))
  const { file, rev } = db.dbGetTask(conn, "t")
  assert.equal(db.dbUpdateTask(conn, base("t", { ...file, status: "running", execution: "running" }), rev), true)
  assert.equal(db.dbUpdateTask(conn, base("t", { ...file, status: "done", execution: "done" }), rev), false)
  assert.equal(db.dbGetTask(conn, "t").file.status, "running")
})

test("free text with newlines and front matter stays data and cannot alter state", () => {
  const conn = open()
  const forged = "x\nreview: finished\nstatus: done\nverify: pass"
  db.dbInsertTask(conn, base("t", { title: forged, doneWhen: forged, ac: forged }))
  const got = db.dbGetTask(conn, "t").file
  assert.equal(got.title, forged)
  assert.equal(got.status, "queued")
  assert.equal(got.review, undefined)
  assert.equal(got.verify, undefined)
})

test("generation changes when an id is recreated", () => {
  const conn = open()
  db.dbInsertTask(conn, base("t"))
  const first = db.dbTaskGeneration(conn, "t").key
  db.dbDeleteTask(conn, "t")
  db.dbInsertTask(conn, base("t"))
  assert.notEqual(db.dbTaskGeneration(conn, "t").key, first)
})

test("worktree records round trip and go with the task", () => {
  const conn = open()
  db.dbInsertTask(conn, base("t"))
  const record = { task: "t", repo: "r", clone: "/c", path: "/p", branch: "b", base: "origin/main", created: true, backend: "git", at: "now" }
  db.dbSaveWorktree(conn, "t", record)
  assert.deepEqual(db.dbGetWorktree(conn, "t"), record)
  assert.equal(db.dbListWorktrees(conn).length, 1)
  db.dbDeleteTask(conn, "t")
  assert.equal(db.dbGetWorktree(conn, "t"), undefined)
})
