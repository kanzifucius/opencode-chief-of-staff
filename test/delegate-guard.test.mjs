import assert from "node:assert/strict"
import test from "node:test"
import "./harness.mjs"
const { delegateRefusal } = await import("../src/plugin/tools.ts")

test("delegated agents cannot call chief gate tools", () => {
  for (const tool of ["task_findings", "task_close", "brief_grill", "task_worktree_remove", "task_open"])
    assert.match(delegateRefusal(tool, "worker"), /chief tool/)
  assert.match(delegateRefusal("task_pr", "worker"), /chief tool/)
})

test("delegates keep the tools they need, and the chief is never refused", () => {
  assert.equal(delegateRefusal("task_submit", "worker"), undefined)
  assert.equal(delegateRefusal("task_pr", "pr-creator"), undefined)
  assert.equal(delegateRefusal("task_close", "chief"), undefined)
  assert.equal(delegateRefusal("task_close", undefined), undefined)
})
