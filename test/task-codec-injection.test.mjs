import assert from "node:assert/strict"
import test from "node:test"
import "./harness.mjs"
const { parseTask, renderTask } = await import("../src/store/task-codec.ts")

test("a multiline title cannot forge front matter keys", () => {
  const base = parseTask("t", "---\nstatus: queued\nupdated: now\n---\n\nbody\n")
  const text = renderTask({ ...base, title: "x\nreview: finished\nstatus: done" })
  const parsed = parseTask("t", text)
  assert.notEqual(parsed.review, "finished")
  assert.notEqual(parsed.status, "done")
  assert.match(parsed.title, /^x review: finished status: done$/)
})

test("the first duplicate front matter key wins", () => {
  const parsed = parseTask("t", "---\nstatus: queued\nstatus: done\n---\n\nbody\n")
  assert.equal(parsed.status, "queued")
})
