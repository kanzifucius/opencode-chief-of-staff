import assert from "node:assert/strict"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { commandsFromDoneWhen } from "../src/tools/verify.ts"
import { fullHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

test("commandsFromDoneWhen prefers backticks then splits", () => {
  assert.deepEqual(commandsFromDoneWhen("Done when: `npm test` and `npm run lint`\n"), ["npm test", "npm run lint"])
  assert.deepEqual(commandsFromDoneWhen("Done when: npm test && npm run lint\n"), ["npm test", "npm run lint"])
  assert.deepEqual(commandsFromDoneWhen("Goal: x\n"), [])
})

test("task_verify runs Done when in the worktree and gates close for high stakes", async () => {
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
  await assert.rejects(h.close({ task: "T-1" }), /Done when: has not passed/)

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
