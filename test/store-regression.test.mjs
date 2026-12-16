import assert from "node:assert/strict"
import { readFile, rm } from "node:fs/promises"
import { test } from "node:test"
import { barrier, fullHost, independentStores, interruptAt } from "./harness.mjs"
import { openStore } from "../src/store/paths.ts"
import { deleteTaskRows, loadTask } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { taskPath } from "../src/store/layout.ts"
import { syncSessionChecklist, updateSessionTask } from "../src/store/sessions.ts"
import { reviewComplete } from "../src/policy/review.ts"

test("concurrent workers update separate records without crossing task identities", async () => {
  const { left, right, reopen } = await independentStores()
  const ready = barrier()
  async function run(store, task, session) {
    await upsertTask(store, task, { title: task, status: "queued" })
    await ready()
    await upsertTask(store, task, { status: "running", session })
  }
  await Promise.all([run(left, "alpha", "ses_a"), run(right, "beta", "ses_b")])
  for (const [id, session] of [["alpha", "ses_a"], ["beta", "ses_b"]]) {
    const task = await loadTask(reopen(), id)
    assert.deepEqual([task.title, task.status, task.session], [id, "running", session])
  }
})

for (const first of ["reviewSpec", "reviewStandards"]) {
  test(`an interrupted view write keeps the persisted ${first} and the next write completes the review`, async () => {
    const { left, right, reopen } = await independentStores()
    const second = first === "reviewSpec" ? "reviewStandards" : "reviewSpec"
    await upsertTask(left, "change", { status: "in-review", [first]: "finished" })
    const patch = { [second]: "finished" }
    await assert.rejects(upsertTask(interruptAt(right, "sessions", "t-default", "tasks"), "change", patch), /Interrupted at sessions\/t-default\/tasks/)
    // State is committed to chief.sqlite before the markdown view is written, so the interruption loses nothing.
    const stored = await loadTask(reopen(), "change")
    assert.equal(stored[first], "finished")
    assert.equal(stored[second], "finished")
    await upsertTask(right, "change", {})
    assert.ok(reviewComplete(await loadTask(left, "change")))
  })
}

test("rebuilding after interrupted checklist sync and replaying completion keeps one checked row", async () => {
  const h = await fullHost()
  const session = "ses_resume"
  await h.sessionStart({ title: "Recovery", session })
  const store = openStore(h.home, h.stateDir)
  const peer = openStore(h.home, h.stateDir)
  await upsertTask(store, "change", { title: "Ship", sessionKey: session, status: "running" })
  const doc = () => readFile(store.file("sessions", session, "spec.md"), "utf8")
  assert.match(await doc(), /- \[ \] `change`/)
  // Folder lookup touches the doc path before the task write; the checklist sync touches it again.
  let docReads = 0
  const interrupted = {
    ...store,
    file(...parts) {
      if (parts.join("/") === `sessions/${session}/spec.md` && ++docReads > 1)
        throw new Error(`Interrupted at ${parts.join("/")}`)
      return store.file(...parts)
    },
  }
  await assert.rejects(upsertTask(interrupted, "change", { status: "done" }), /Interrupted at sessions/)
  assert.equal((await loadTask(peer, "change")).status, "done")
  await syncSessionChecklist(peer, session)
  assert.match(await doc(), /`change` — Ship\n\s+status: done/)
  // Closure removes the live record before recording the closed ledger entry.
  await rm(await taskPath(peer, "change"))
  deleteTaskRows(peer, "change")
  for (const writer of [peer, store])
    await updateSessionTask(writer, session, "change", { open: false, status: "done" })
  await syncSessionChecklist(store, session)
  assert.deepEqual((await doc()).match(/- \[.\] `change`/g), ["- [x] `change`"])
})
