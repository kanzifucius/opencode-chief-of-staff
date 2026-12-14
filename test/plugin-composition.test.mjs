import assert from "node:assert/strict"
import { test } from "node:test"
import { fullHost } from "./harness.mjs"

test("home binds prompts before execution guards; child instances keep the shared registration order", async () => {
  const host = await fullHost({ features: { liveCapture: true } })
  const child = await host.boot(host.app)
  const shared = ["command.transform", "command.transform", "agent.transform", "permission.evaluate", "tool.transform"]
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
