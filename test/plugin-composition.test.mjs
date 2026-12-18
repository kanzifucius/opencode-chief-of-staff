import assert from "node:assert/strict"
import path from "node:path"
import { test } from "node:test"
import { fullHost } from "./harness.mjs"

test("home binds prompts before execution guards; child instances keep the shared registration order", async () => {
  const host = await fullHost({ features: { liveCapture: true } })
  await host.doc("T-1")
  await host.worktree({ task: "T-1", repo: "app" })
  const child = await host.boot(path.join(host.home, "worktrees/app/T-1"))
  const shared = ["command.transform", "command.transform", "permission.evaluate", "tool.transform"]
  const hooks = [
    "tool.execute.before", "tool.execute.after", "session.experimental.idle", "session.context",
    "session.experimental.model.resolve", "session.model.request",
  ]
  assert.deepEqual(host.at.order, [...shared, "session.prompt", ...hooks])
  assert.deepEqual(child.order, [...shared, ...hooks])
  for (const instance of [host.at, child]) {
    assert.deepEqual(Object.keys(instance.tools), host.toolNames)
    assert.equal(instance.tools.task_pr.options.codemode, false)
    assert.equal(instance.tools.task_verify.options.codemode, false)
  }
})
