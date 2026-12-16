import assert from "node:assert/strict"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { markdownTasks, memoryTasks } from "../src/store/task-repository.ts"
import { specGateRefusal } from "../src/tools/spec.ts"

for (const adapter of [markdownTasks, memoryTasks]) {
  test(`${adapter.name}: conditional writes, isolated snapshots and spec gate`, async () => {
    const { left } = await independentStores()
    const repo = adapter(left)
    assert.equal(await repo.get("b"), undefined)
    await assert.rejects(repo.update("b", {}), /does not exist/)
    await assert.rejects(repo.archive("b", "completed"), /does not exist/)
    const race = await Promise.allSettled([repo.create("b", { sessionKey: "doc" }), repo.create("b", { sessionKey: "doc" })])
    assert.equal(race.filter(result => result.status === "fulfilled").length, 1)
    assert.match(race.find(result => result.status === "rejected").reason.message, /already exists/)
    await repo.create("a", { title: "First", sessionKey: "doc", blockedBy: ["b"] })
    const files = await repo.list()
    assert.deepEqual(files.map(file => file.task), ["a", "b"])
    files[0].blockedBy.push("other")
    assert.deepEqual((await repo.get("a")).blockedBy, ["b"])
    assert.match(await specGateRefusal(left, { session: "doc", sessions: [] }, repo), /has no spec yet/)
    await Promise.all(["x", "y"].map(id => repo.update("a", async current => {
      await new Promise(resolve => setImmediate(resolve))
      return { blockedBy: [...current.blockedBy, id] }
    })))
    assert.deepEqual((await repo.get("a")).blockedBy.sort(), ["b", "x", "y"])
  })

  test(`${adapter.name}: archive is immutable per generation and leaves cleanup to close`, async () => {
    const { left } = await independentStores()
    const repo = adapter(left)
    await repo.create("a", { title: "First", sessionKey: "doc", status: "done", verify: "pass" })
    const first = await repo.archive("a", "completed", "original", "abc")
    const retry = await repo.archive("a", "completed", "replacement")
    assert.equal(retry.closedAt, first.closedAt)
    assert.equal(retry.outcome, "original")
    assert.equal(retry.commit, "abc")
    assert.equal(retry.verify, "pass")
    await assert.rejects(repo.archive("a", "cancelled"), /already archived/)
    await repo.update("a", { title: "Second" })
    const second = await repo.archive("a", "cancelled")
    assert.notEqual(second.revision, first.revision)
    assert.equal(second.title, "Second")
  })
}
