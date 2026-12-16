import assert from "node:assert/strict"
import test from "node:test"
import { applyTaskPatch } from "../src/store/task-domain.ts"
import { taskSnapshot } from "../src/store/task-db.ts"

test("review, decisions and delivery retain execution across writes", () => {
  for (const execution of ["running", "done"]) {
    let file
    const write = patch => file = taskSnapshot(applyTaskPatch("a", file, patch))
    write({ status: execution })
    write({ status: "in-review" })
    write({ status: "needs-decision" })
    write({ prStatus: "blocked" })
    assert.equal(file.status, "needs-decision")
    assert.equal(file.execution, execution)
    write({ intervention: "none" })
    assert.equal(file.status, "in-review")
    write({ review: "finished", prStatus: "done" })
    assert.equal(file.status, execution)
    assert.equal(file.assurance, "finished")
    assert.equal(file.prStatus, "done")
  }
})

test("every status keeps an independent PR outcome through normalisation", () => {
  for (const status of ["queued", "running", "done", "in-review", "blocked", "needs-decision"]) {
    const file = applyTaskPatch("a", undefined, { status, prStatus: "blocked" })
    assert.equal(file.status, status)
    assert.equal(file.prStatus, "blocked")
    assert.deepEqual(taskSnapshot(file), taskSnapshot(taskSnapshot(file)))
    assert.equal(taskSnapshot(file).status, status)
  }
})
