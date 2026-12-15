// Context hook hand-off: brief injection, read-only write-tool stripping, reply/tool trimming.
// Driven by the stub host: no OpenCode server and no model.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  applyContextHandoff,
  briefHeadings,
  handoffNote,
  isReadOnlyLabel,
  stripWriteTools,
  trimLines,
  WRITE_TOOLS,
} from "../src/policy/context.ts"
import { fullHost, routingHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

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

test("briefHeadings reads Goal, Scope and Done when", () => {
  const text = `# T-1 Fix rounding
Goal: invoices round half-up.
Pointers: src/tax.ts
Scope: tax helpers only; do not touch UI.
Done when: npm test
Stop and report if: schema changes.
`
  assert.deepEqual(briefHeadings(text), {
    goal: "invoices round half-up.",
    scope: "tax helpers only; do not touch UI.",
    doneWhen: "npm test",
  })
})

test("handoffNote names the brief path and excerpts", () => {
  const note = handoffNote("/home/.chief/briefs/T-1.md", "Goal: ship it\nScope: one file\nDone when: npm test\n", 8)
  assert.match(note, /Brief: \/home\/\.chief\/briefs\/T-1\.md/)
  assert.match(note, /^Goal: ship it$/m)
  assert.match(note, /^Scope: one file$/m)
  assert.match(note, /^Done when: npm test$/m)
  assert.match(note, /at most 8 lines/)
})

test("handoffNote names a session brief task slice", () => {
  const note = handoffNote({
    briefPath: "/home/.chief/sessions/ses_1.md",
    text: "Goal: ship it\nScope: one file\nDone when: npm test\n",
    replyLines: 8,
    source: "session",
    taskId: "billing-fix",
    ac: "WHEN decimals, SHALL round.",
  })
  assert.match(note, /Session brief: \/home\/\.chief\/sessions\/ses_1\.md; Task: `billing-fix`/)
  assert.match(note, /^Goal: ship it$/m)
  assert.match(note, /^AC: WHEN decimals, SHALL round\.$/m)
  assert.doesNotMatch(note, /^Brief:/m)
})

test("isReadOnlyLabel covers review, scout labels and scout/reviewer agents", () => {
  assert.equal(isReadOnlyLabel("review", "worker"), true)
  assert.equal(isReadOnlyLabel("gather/deep", "worker"), true)
  assert.equal(isReadOnlyLabel("size", "worker"), true)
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

test("applyContextHandoff injects the brief, strips writers for review, and trims assistant text", () => {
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
    cfg: { briefs: true, replyLines: 3 },
    bound: true,
    label: "review",
    briefPath: "/tmp/briefs/T-9.md",
    briefText: "Goal: check the diff\nScope: app only\nDone when: npm test\n",
  })
  assert.equal("write" in event.tools, false)
  assert.equal("edit" in event.tools, false)
  assert.ok(event.tools.read)
  const note = event.system.at(-1).text
  assert.match(note, /Brief: \/tmp\/briefs\/T-9\.md/)
  assert.match(note, /Goal: check the diff/)
  assert.match(note, /Done when: npm test/)
  assert.match(event.messages[0].content[0].text, /trimmed to 3 lines/)
  assert.match(event.messages[1].content[0].result.value, /trimmed to 120 lines/)
})

test("an unbound chief session is left alone aside from scout write stripping", () => {
  const chief = contextEvent({ agent: "chief", sessionID: "chief" })
  const before = JSON.stringify(chief)
  applyContextHandoff(chief, { cfg: { briefs: true, replyLines: 2 }, bound: false })
  assert.equal(JSON.stringify(chief), before)

  const scout = contextEvent({ agent: "scout", sessionID: "scout-1" })
  applyContextHandoff(scout, { cfg: { briefs: true, replyLines: 2 }, bound: false, label: "size" })
  assert.equal("write" in scout.tools, false)
  assert.equal(scout.system.length, 1)
})

test("the stub host registers a context hook that injects the brief for a bound child", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  assert.equal(typeof h.at.hooks.context, "function")
  await h.brief("T-1", `# T-1\nGoal: fix tax\nScope: tax.ts\nDone when: npm test\n`)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const child = await h.start(sent)
  const event = contextEvent({ sessionID: child, agent: "worker" })
  await h.at.hooks.context(event)
  const note = event.system.at(-1)?.text ?? ""
  assert.match(note, new RegExp(`Brief: .*briefs/T-1\\.md`))
  assert.match(note, /Goal: fix tax/)
  assert.match(note, /Done when: npm test/)
  assert.ok(event.tools.write)
})

test("applyContextHandoff keeps write for a reviewer that has a report", () => {
  const event = contextEvent({ agent: "reviewer" })
  applyContextHandoff(event, {
    cfg: { briefs: true, replyLines: 3 },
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
    cfg: { briefs: true, replyLines: 3 },
    bound: true,
    label: "lookup",
    report: "/tmp/.chief/sessions/s/reports/T-1-standards.md",
  })
  assert.equal("write" in event.tools, false)
  assert.equal("edit" in event.tools, false)
})

test("a bound review child loses write tools on the context request", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await h.brief("T-2", `# T-2\nGoal: review\nScope: app\nDone when: npm test\n`)
  const sent = await h.delegate("reviewer", "[review] T-2")
  const child = await h.start(sent)
  const event = contextEvent({ sessionID: child, agent: "reviewer" })
  await h.at.hooks.context(event)
  assert.equal("write" in event.tools, false)
  assert.equal("edit" in event.tools, false)
  assert.equal("patch" in event.tools, false)
  assert.ok(event.tools.read)
})

test("routing-only hosts still register context when a store exists", async () => {
  const h = await routingHost({ briefs: false, tasks: true })
  assert.equal(typeof h.at.hooks.context, "function")
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  // Without briefs there is no pending job / prompt binding for impl; context still runs and leaves tools alone.
  const event = contextEvent({ sessionID: "chief", agent: "chief" })
  await h.at.hooks.context(event)
  assert.ok(event.tools.write)
  assert.equal(event.system.length, 1)
})
