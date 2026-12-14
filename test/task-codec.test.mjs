import assert from "node:assert/strict"
import test from "node:test"
import { parseTask, renderTask } from "../src/store/task-codec.ts"

function roundTrip(text) {
  const file = parseTask("legacy", text)
  const markdown = renderTask(file)
  assert.deepEqual(parseTask("legacy", markdown), file)
  return file
}

test("body-only tasks retain their heading and Markdown", () => {
  const body = "# Fix: retry\n\n---\n\nDetails"
  const file = roundTrip(body)
  assert.equal(file.title, "Fix: retry")
  assert.equal(file.status, "queued")
  assert.equal(file.body, body)
})

test("legacy flat spend, review and text seams survive canonicalisation", () => {
  const file = roundTrip(`---
status: done
updated: 2024-01-01T00:00:00Z
review: finished
seams: CLI: smoke
cost: 1.25
tokens: {"input":42}
blocked_by: [" a ","a",null,"b"]
pr_draft: false
---
# Old task`)
  assert.equal(file.spend.cost, 1.25)
  assert.equal(file.spend.tokens.input, 42)
  assert.equal(file.review, "finished")
  assert.equal(file.seams, "CLI: smoke")
  assert.deepEqual(file.blockedBy, ["a", "b"])
  assert.equal(file.prDraft, false)
})
