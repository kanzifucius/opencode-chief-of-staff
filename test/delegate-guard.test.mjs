import assert from "node:assert/strict"
import test from "node:test"
import "./harness.mjs"
const { delegateRefusal } = await import("../src/plugin/tools.ts")

test("delegated agents cannot call chief gate tools", () => {
  for (const tool of ["task_findings", "task_close", "session_decide", "task_open"])
    assert.match(delegateRefusal(tool, "worker"), /chief tool/)
  assert.match(delegateRefusal("task_pr", "worker"), /chief tool/)
})

test("delegates keep the tools they need, and the chief is never refused", () => {
  assert.equal(delegateRefusal("task_submit", "worker"), undefined)
  assert.equal(delegateRefusal("task_pr", "pr-creator"), undefined)
  assert.equal(delegateRefusal("task_close", "chief"), undefined)
  assert.equal(delegateRefusal("task_close", undefined), undefined)
})

test("the tools reference names every chief-only tool", async () => {
  const { readFileSync } = await import("node:fs")
  const { registeredToolNames } = await import("../src/plugin/tools.ts")
  const doc = readFileSync(new URL("../docs-site/docs/reference/tools.md", import.meta.url), "utf8")
  const section = doc.slice(doc.indexOf("## Chief-only tools"), doc.indexOf("**Safety limits.**"))
  const all = registeredToolNames({ sessions: true, spec: true, worktrees: true, areas: true })
  const chiefOnly = all.filter((name) => delegateRefusal(name, "worker") !== undefined)
  for (const name of chiefOnly) assert.ok(section.includes(`\`${name}\``), `${name} missing from the chief-only list`)
  for (const name of all.filter((n) => !chiefOnly.includes(n))) assert.ok(section.includes(`\`${name}\``), `${name} missing from the delegate list`)
})
