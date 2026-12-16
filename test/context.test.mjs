// Context hook hand-off: doc injection, read-only write-tool stripping, reply/tool trimming.
// Driven by the stub host: no OpenCode server and no model.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  applyContextHandoff,
  docHeadings,
  handoffNote,
  isReadOnlyLabel,
  stripWriteTools,
  trimLines,
  WRITE_TOOLS,
} from "../src/policy/context.ts"
import { fullHost, routingHost } from "./harness.mjs"


function contextEvent(overrides = {}) {
  return {
    sessionID: "child-1",
    agent: "worker",
    system: [{ type: "text", text: "base" }],
    messages: [],
    tools: {
      read: { description: "read", input: {} },
      write: { description: "write", input: {} },
      edit: { description: "edit", input: {} },
      patch: { description: "patch", input: {} },
      shell: { description: "shell", input: {} },
    },
    options: {},
    ...overrides,
  }
}

test("docHeadings reads Problem, Solution and Done when", () => {
  const text = `# T-1 Fix rounding
Problem: invoices round half-up.
Pointers: src/tax.ts
Solution: tax helpers only; do not touch UI.
Done when: npm test
Stop and report if: schema changes.
`
  assert.deepEqual(docHeadings(text), {
    problem: "invoices round half-up.",
    solution: "tax helpers only; do not touch UI.",
    doneWhen: "npm test",
  })
})

test("handoffNote names the doc path and excerpts", () => {
  const note = handoffNote("/home/.chief/docs/T-1.md", "Problem: ship it\nSolution: one file\nDone when: npm test\n", 8)
  assert.match(note, /Doc: \/home\/\.chief\/docs\/T-1\.md/)
  assert.match(note, /^Problem: ship it$/m)
  assert.match(note, /^Solution: one file$/m)
  assert.match(note, /^Done when: npm test$/m)
  assert.match(note, /at most 8 lines/)
})

test("handoffNote names a session task slice", () => {
  const note = handoffNote({
    docPath: "/home/.chief/sessions/ses_1.md",
    text: "Problem: ship it\nSolution: one file\nDone when: npm test\n",
    replyLines: 8,
    source: "session",
    taskId: "billing-fix",
    ac: "WHEN decimals, SHALL round.",
  })
  assert.match(note, /Session: \/home\/\.chief\/sessions\/ses_1\.md; Task: `billing-fix`/)
  assert.match(note, /^Problem: ship it$/m)
  assert.match(note, /^AC: WHEN decimals, SHALL round\.$/m)
  assert.doesNotMatch(note, /^Doc:/m)
})

test("isReadOnlyLabel covers review, scout labels and scout/reviewer agents", () => {
  assert.equal(isReadOnlyLabel("review", "worker"), true)
  assert.equal(isReadOnlyLabel("lookup", "worker"), true)
  assert.equal(isReadOnlyLabel("impl/low", "worker"), false)
  assert.equal(isReadOnlyLabel("impl/low", "scout"), true)
  assert.equal(isReadOnlyLabel(undefined, "reviewer"), true)
  assert.equal(isReadOnlyLabel(undefined, "chief"), false)
})

test("stripWriteTools removes built-in writers when present", () => {
  const tools = { read: {}, write: {}, edit: {}, patch: {}, apply_patch: {}, multiedit: {}, shell: {} }
  stripWriteTools(tools)
  for (const name of WRITE_TOOLS) assert.equal(name in tools, false)
  assert.ok(tools.read)
  assert.ok(tools.shell)
})

test("stripWriteTools can keep the write tool and still remove the other writers", () => {
  const tools = { read: {}, write: {}, edit: {}, patch: {}, apply_patch: {}, multiedit: {}, shell: {} }
  stripWriteTools(tools, ["write"])
  assert.ok(tools.write)
  assert.ok(tools.read)
  assert.equal("edit" in tools, false)
  assert.equal("patch" in tools, false)
  assert.equal("apply_patch" in tools, false)
  assert.equal("multiedit" in tools, false)
})

test("trimLines keeps short text and caps long text", () => {
  assert.equal(trimLines("a\nb", 10, "reply budget"), "a\nb")
  const long = Array.from({ length: 5 }, (_, i) => `line-${i}`).join("\n")
  const trimmed = trimLines(long, 2, "reply budget")
  assert.equal(trimmed.split("\n").length, 3)
  assert.match(trimmed, /trimmed to 2 lines/)
})

test("applyContextHandoff injects the doc, strips writers for review, and trims assistant text", () => {
  const event = contextEvent({
    agent: "reviewer",
    messages: [
      {
        role: "assistant",
        content: [{ type: "text", text: Array.from({ length: 20 }, (_, i) => `r${i}`).join("\n") }],
      },
      {
        role: "tool",
        content: [{
          type: "tool-result",
          id: "1",
          name: "read",
          result: { type: "text", value: Array.from({ length: 500 }, (_, i) => `t${i}`).join("\n") },
        }],
      },
    ],
  })
  applyContextHandoff(event, {
    cfg: { sessions: true, replyLines: 3 },
    bound: true,
    label: "review",
    docPath: "/tmp/docs/T-9.md",
    docText: "Problem: check the diff\nSolution: app only\nDone when: npm test\n",
  })
  assert.equal("write" in event.tools, false)
  assert.equal("edit" in event.tools, false)
  assert.ok(event.tools.read)
  const note = event.system.at(-1).text
  assert.match(note, /Doc: \/tmp\/docs\/T-9\.md/)
  assert.match(note, /Problem: check the diff/)
  assert.match(note, /Done when: npm test/)
  assert.match(event.messages[0].content[0].text, /trimmed to 3 lines/)
  assert.match(event.messages[1].content[0].result.value, /trimmed to 120 lines/)
})

test("an unbound chief session is left alone aside from scout write stripping", () => {
  const chief = contextEvent({ agent: "chief", sessionID: "chief" })
  const before = JSON.stringify(chief)
  applyContextHandoff(chief, { cfg: { sessions: true, replyLines: 2 }, bound: false })
  assert.equal(JSON.stringify(chief), before)

  const scout = contextEvent({ agent: "scout", sessionID: "scout-1" })
  applyContextHandoff(scout, { cfg: { sessions: true, replyLines: 2 }, bound: false, label: "size" })
  assert.equal("write" in scout.tools, false)
  assert.equal(scout.system.length, 1)
})

test("the stub host registers a context hook that injects the doc for a bound child", async () => {
  const h = await fullHost({ worktrees: false, areas: false, cloneMissing: false })
  assert.equal(typeof h.at.hooks.context, "function")
  await h.doc("T-1", `# T-1\nProblem: fix tax\nSolution: tax.ts\nDone when: npm test\n`)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const child = await h.start(sent)
  const event = contextEvent({ sessionID: child, agent: "worker" })
  await h.at.hooks.context(event)
  const note = event.system.at(-1)?.text ?? ""
  assert.match(note, /Session: .*spec\.md; Task: `T-1`/)
  assert.match(note, /Problem: fix tax/)
  assert.match(note, /Done when: npm test/)
  assert.ok(event.tools.write)
})

test("applyContextHandoff keeps write for a reviewer that has a report", () => {
  const event = contextEvent({ agent: "reviewer" })
  applyContextHandoff(event, {
    cfg: { sessions: true, replyLines: 3 },
    bound: true,
    label: "review/standards",
    report: "/tmp/.chief/sessions/s/reports/T-1-standards.md",
  })
  assert.ok(event.tools.write)
  assert.equal("edit" in event.tools, false)
  assert.equal("patch" in event.tools, false)
  assert.equal("apply_patch" in event.tools, false)
  assert.equal("multiedit" in event.tools, false)
  assert.ok(event.tools.read)
})

test("a report path does not keep write for a scout", () => {
  const event = contextEvent({ agent: "scout" })
  applyContextHandoff(event, {
    cfg: { sessions: true, replyLines: 3 },
    bound: true,
    label: "lookup",
    report: "/tmp/.chief/sessions/s/reports/T-1-standards.md",
  })
  assert.equal("write" in event.tools, false)
  assert.equal("edit" in event.tools, false)
})

test("a bound review child keeps write only for its report on the context request", async () => {
  const h = await fullHost()
  await h.doc("T-2", `# T-2\nProblem: review\nSolution: app\nDone when: npm test\n`)
  await h.worktree({ task: "T-2", repo: "app" })
  const sent = await h.delegate("reviewer", "[review/spec] T-2")
  const child = await h.start(sent)
  const event = contextEvent({ sessionID: child, agent: "reviewer" })
  await h.at.hooks.context(event)
  assert.ok(event.tools.write)
  assert.equal("edit" in event.tools, false)
  assert.equal("patch" in event.tools, false)
  assert.ok(event.tools.read)
})

test("routing-only hosts still register context when a store exists", async () => {
  const h = await routingHost({ sessions: false, tasks: true })
  assert.equal(typeof h.at.hooks.context, "function")
  // Without docs there is no pending job / prompt binding for impl; context still runs and leaves tools alone.
  const event = contextEvent({ sessionID: "chief", agent: "chief" })
  await h.at.hooks.context(event)
  assert.ok(event.tools.write)
  assert.equal(event.system.length, 1)
})
