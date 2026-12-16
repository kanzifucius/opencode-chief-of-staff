import assert from "node:assert/strict"
import test from "node:test"
import { renderTask, viewBody } from "../src/store/task-codec.ts"
import { normalizeTask } from "../src/store/task-db.ts"

test("the view keeps the human body between renders and follows the title", () => {
  const file = normalizeTask({ task: "t", status: "queued", updated: "now", title: "Fix: retry" })
  const first = renderTask(file)
  assert.match(first, /^# Fix: retry$/m)
  const edited = `${first.trimEnd()}\n\nMy own notes.\n`
  const second = renderTask({ ...file, title: "Fix: retries" }, viewBody(edited))
  assert.match(second, /^# Fix: retries$/m)
  assert.match(second, /My own notes\./)
  assert.doesNotMatch(second, /# Fix: retry$/m)
})

test("normalising drops blanks, bad enums and duplicate edges", () => {
  const file = normalizeTask({ task: "t", status: "done", updated: "now", verify: "maybe", stakes: "extreme",
    blockedBy: [" a ", "a", "b", ""], seams: " ", branch: "  " })
  assert.equal(file.verify, undefined)
  assert.equal(file.stakes, undefined)
  assert.deepEqual(file.blockedBy, ["a", "b"])
  assert.equal(file.seams, undefined)
  assert.equal(file.branch, undefined)
})
