import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { openChiefDb, dbAll, dbLoad } from "../src/store/db.ts"
import { listIndex } from "../src/store/layout.ts"
import { parseFrontMatter } from "../src/store/session-codec.ts"
import { parseTask } from "../src/store/task-codec.ts"
import { escapeRegExp } from "../src/store/paths.ts"
import { assertBranchName } from "../src/store/worktrees.ts"

test("escapeRegExp makes a dotted task id match literally", () => {
  const re = new RegExp(`^${escapeRegExp("a.b+c")}\\s+`)
  assert.equal(re.test("a.b+c title"), true)
  assert.equal(re.test("aXb+c title"), false)
})

test("front matter with CRLF line endings parses", () => {
  const text = "---\r\nstatus: done\r\ntitle: Hello\r\n---\r\n\r\nbody\r\n"
  assert.equal(parseFrontMatter(text).meta.title, "Hello")
  const task = parseTask("t", text)
  assert.equal(task.status, "done")
  assert.equal(task.title, "Hello")
})

test("malformed JSON in completionRuns or reviewFindings does not throw", () => {
  const task = parseTask("t", "---\nstatus: queued\ncompletionRuns: {nope\nreviewFindings: [x\n---\n\nbody\n")
  assert.equal(task.completionRuns, undefined)
  assert.equal(task.reviewFindings, undefined)
})

test("a corrupt database row is skipped in lists and named on load", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "corrupt-"))
  const db = openChiefDb(path.join(dir, "chief.sqlite"))
  db.prepare("INSERT INTO records (kind, id, payload) VALUES (?, ?, ?)").run("runs", "good", "{}")
  db.prepare("INSERT INTO records (kind, id, payload) VALUES (?, ?, ?)").run("runs", "bad", "{oops")
  assert.equal(dbAll(db, "runs").length, 1)
  assert.throws(() => dbLoad(db, "runs", "bad"), /runs\/bad holds unreadable JSON/)
})

test("a leftover index temp file is not listed as a task", async () => {
  const { left: store } = await independentStores()
  await mkdir(store.file("index"), { recursive: true })
  await writeFile(store.file("index", "real"), "sessions/s1\n")
  await writeFile(store.file("index", "real.123.456.tmp"), "sessions/s1\n")
  assert.deepEqual([...(await listIndex(store)).keys()], ["real"])
})

test("branch names git would reject are refused", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "branch-"))
  execFileSync("git", ["-C", dir, "init", "-q"])
  await assertBranchName(dir, "feat/ok-1")
  for (const bad of ["has space", "a..b", "-flag", "", "x.lock", "end/"]) {
    await assert.rejects(assertBranchName(dir, bad), /not a valid git branch name/, bad)
  }
})
