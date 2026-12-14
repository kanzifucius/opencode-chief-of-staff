// Bug loop: a kind: bug task needs a failing Done when command before implement.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { loadTask } from "../src/store/tasks.ts"
import { fullHost, PROVIDER, routingHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

async function rate(h, task) {
  await h.size({ task, paths: h.small ?? [h.invoice] })
  await h.rate({ task, files: [h.invoice], ...known })
  await h.stakes({ task, stakes: "high" })
}

async function openBug(h, task, kind = "bug") {
  await h.open({
    title: task,
    task,
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
    ...(kind ? { kind } : {}),
  })
}

test("kind bug refuses implement when Done when has not failed", async () => {
  const h = await routingHost({ bugLoop: true })
  await openBug(h, "unreproduced")
  await rate(h, "unreproduced")
  await assert.rejects(
    h.delegate("worker", "[impl/high] unreproduced x"),
    /Bug unreproduced has no failing Done when command yet/,
  )
})

test("a recorded task_verify fail allows implement and does not mark the bug done", async () => {
  const h = await fullHost({ bugLoop: true })
  await h.open({
    title: "Failing check",
    task: "failing-check",
    kind: "bug",
    doneWhen: "`node -e \"process.exit(1)\"`",
    ac: "WHEN the bug is fixed, the system SHALL pass its checks.",
  })
  await h.brief("failing-check", "# failing-check\nGoal: reproduce\nScope: billing\nDone when: `node -e \"process.exit(1)\"`\n")
  await rate(h, "failing-check")
  await h.worktree({ task: "failing-check", repo: "app" })
  await assert.rejects(h.delegate("worker", "[impl/high] failing-check x"), /no failing Done when command yet/)
  const verified = await h.verify({ task: "failing-check" })
  assert.match(verified, /Verify: fail/)
  const store = openStore(h.home, h.stateDir)
  const record = await loadTask(store, "failing-check")
  assert.equal(record?.verify, "fail")
  assert.equal(record?.bugLoop, "node -e \"process.exit(1)\"")
  assert.notEqual(record?.status, "done")
  const sent = await h.delegate("worker", "[impl/high] failing-check x")
  assert.match(sent.description, /^\[impl\] failing-check/)
  // A failed Done when advances the next implement one step along profileOrder.
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`)
})

test("kind omitted behaves as today when features.bugLoop is on", async () => {
  const h = await routingHost({ bugLoop: true })
  await openBug(h, "feature-task", "")
  await rate(h, "feature-task")
  const sent = await h.delegate("worker", "[impl/normal] feature-task x")
  assert.match(sent.description, /^\[impl\] feature-task/)
})

test("kind bug still implements when features.bugLoop is off", async () => {
  const h = await routingHost({ bugLoop: false })
  await openBug(h, "flag-off-bug")
  await rate(h, "flag-off-bug")
  const sent = await h.delegate("worker", "[impl/high] flag-off-bug x")
  assert.match(sent.description, /^\[impl\] flag-off-bug/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("task_bug_loop records a Done when command and allows implement", async () => {
  const h = await routingHost({ bugLoop: true })
  await openBug(h, "chief-ran")
  await rate(h, "chief-ran")
  await assert.rejects(h.delegate("worker", "[impl/high] chief-ran x"), /no failing Done when command yet/)
  await assert.rejects(
    h.bugLoop({ task: "chief-ran", command: "npm run lint" }),
    /is not a Done when command for chief-ran/,
  )
  assert.match(
    await h.bugLoop({ task: "chief-ran", command: "npm test" }),
    /Recorded bug loop for chief-ran: npm test/,
  )
  const sent = await h.delegate("worker", "[impl/high] chief-ran x")
  assert.match(sent.description, /^\[impl\] chief-ran/)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})
