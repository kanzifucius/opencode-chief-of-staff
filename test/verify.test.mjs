import assert from "node:assert/strict"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { commandsFromDoneWhen, ranNoChecks } from "../src/tools/verify.ts"
import { fullHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

test("commandsFromDoneWhen prefers backticks then splits", () => {
  assert.deepEqual(commandsFromDoneWhen("Done when: `npm test` and `npm run lint`\n"), ["npm test", "npm run lint"])
  assert.deepEqual(commandsFromDoneWhen("Done when: npm test && npm run lint\n"), ["npm test", "npm run lint"])
  assert.deepEqual(commandsFromDoneWhen("Goal: x\n"), [])
})

test("task_verify runs Done when in the worktree and gates close until it passes", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.size({ task: "T-1", paths: [h.invoice] })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1", "# T-1\nGoal: x\nDone when: `node -e \"process.exit(1)\"`\n")
  await h.worktree({ task: "T-1", repo: "app" })
  assert.match(await h.verify({ task: "T-1" }), /^Verify: fail/)
  assert.match(await h.taskFile("T-1"), /^verify: fail$/m)

  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done", stakes: "high", verify: "fail", review: "finished", findings: "none" })
  await assert.rejects(h.close({ task: "T-1" }), /needs a passing task_verify/)

  await h.brief("T-1", "# T-1\nGoal: x\nDone when: `node -e \"process.exit(0)\"`\n")
  assert.match(await h.verify({ task: "T-1" }), /^Verify: pass/)
  assert.match(await h.taskFile("T-1"), /^verify: pass$/m)
  assert.match(await h.removeWorktree({ task: "T-1" }), /removed/)
  assert.match(await h.close({ task: "T-1", outcome: "Verified" }), /^Closed T-1/)
})

test("task_verify refuses a missing worktree", async () => {
  const h = await fullHost()
  await h.brief("T-9", "# T-9\nDone when: `node -e \"process.exit(0)\"`\n")
  await assert.rejects(h.verify({ task: "T-9" }), /No worktree on disk/)
})

test("ranNoChecks matches a runner that skipped the suite", () => {
  assert.equal(ranNoChecks("No unit-test-relevant changes; nothing to run"), true)
  assert.equal(ranNoChecks("nothing to run"), true)
  assert.equal(ranNoChecks("ok 12 tests"), false)
  assert.equal(ranNoChecks(""), false)
})

test("task_verify does not record a pass when the command ran no checks", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.brief(
    "T-skip",
    '# T-skip\nGoal: x\nScope: x\nDone when: `node -e "console.log(\'No unit-test-relevant changes; nothing to run\')"`\n',
  )
  await h.worktree({ task: "T-skip", repo: "app" })
  await assert.rejects(h.verify({ task: "T-skip" }), /ran no checks/)
  assert.doesNotMatch(await h.taskFile("T-skip"), /^verify: pass$/m)
})

test("task_verify still records a pass when a real command exits 0", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.brief("T-ok", '# T-ok\nGoal: x\nScope: x\nDone when: `node -e "process.exit(0)"`\n')
  await h.worktree({ task: "T-ok", repo: "app" })
  assert.match(await h.verify({ task: "T-ok" }), /^Verify: pass/)
  assert.match(await h.taskFile("T-ok"), /^verify: pass$/m)
})
