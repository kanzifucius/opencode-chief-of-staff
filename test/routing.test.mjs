// Routing, sizing and the complexity rubric, with the other parts switched off: the plugin used for routing alone.
// Driven by a stub host: no OpenCode server and no model.
import assert from "node:assert/strict"
import { access, readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { parseDelegate, resetConfigDeprecationWarnings, resolveConfig } from "../src/config/resolve.ts"
import { PROVIDER, routingHost as host } from "./harness.mjs"

const exists = (p) => access(p).then(() => true, () => false)

const known = { cause_known: true, design_choice: false }

test("registers both tools", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-1", paths: h.small }), /^Load: files=4 repos=2 bytes=1000 approx_tokens=250\nContext load: light\. No gathering\. Next: call task_complexity for T-1\./)
  assert.match(
    await h.rate({ task: "T-1", files: [h.invoice], ...known }),
    /^Complexity: low \(files=1 dirs=1 cause_known=yes design_choice=no\)\nNext: call task_stakes for T-1\. Then worker "\[impl\] T-1"\./,
  )
})

test("an implementation needs a task id and a size record", async () => {
  const h = await host()
  await assert.rejects(h.delegate("worker", "[impl/normal]"), /Put the task id straight after the label/)
  // The first word after the label is the task id, whatever it is.
  await assert.rejects(h.delegate("worker", "[impl/normal] fix the rounding"), /No size recorded for fix/)
  await assert.rejects(h.delegate("worker", "[impl/normal] T-1 x"), /No size recorded for T-1/)
  await h.size({ task: "T-1", paths: h.small })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(sent.description, /^\[impl\] T-1/)
  assert.equal(sent.prompt, "P")
})

test("rated implement labels rewrite to impl and keep the profile worker", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const up = await h.delegate("worker", "[impl/high] T-1 x")
  assert.equal(up.description, `[impl] T-1 x · ${PROVIDER}/tier-mid`)
  assert.equal(up.model, `${PROVIDER}/tier-mid`)
  await h.size({ task: "T-2", paths: h.large.slice(0, 6) })
  await h.rate({ task: "T-2", files: [h.invoice, h.orders[0], h.orders[1]], ...known })
  await h.stakes({ task: "T-2", stakes: "low" })
  const down = await h.delegate("worker", "[impl/low] T-2 x")
  assert.equal(down.description, `[impl] T-2 x · ${PROVIDER}/tier-mid`)
  assert.equal(down.model, `${PROVIDER}/tier-mid`)
})

test("the rubric maps answers to a level", async () => {
  const h = await host()
  const level = async (input) => /^Complexity: (\w+)/.exec(await h.rate({ task: "T-1", ...known, ...input }))[1]
  assert.equal(await level({ files: [h.invoice] }), "low")
  assert.equal(await level({ files: [h.invoice, h.tax] }), "low")
  assert.equal(await level({ files: [h.invoice, h.tax, h.orders[0]] }), "normal")
  assert.equal(await level({ files: [h.invoice, ...h.orders] }), "normal")
  assert.equal(await level({ files: [h.invoice], cause_known: false }), "high")
  assert.equal(await level({ files: [h.invoice], design_choice: true }), "high")
  assert.equal(await level({ files: [h.invoice, h.orders[0], h.rounding] }), "high")
  assert.equal(await level({ files: [path.join(h.home, "repos/app/src/billing/new-file.ts")] }), "low")
  const record = await readFile(await h.located("tasks", "T-1.md"), "utf8")
  assert.match(record, /"level":"low"/)
  assert.match(record, /"files":1/)
  assert.equal(await exists(h.state("complexity", "T-1.json")), false)
  assert.equal(await exists(h.state("size", "T-1.json")), false)
})

test("a rating must stay inside the size record", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(h.rate({ task: "T-1", files: [h.invoice, h.orders[0]], ...known }), /Not in the size record for T-1: .*discount\.ts\. Call task_size again/)
  await assert.rejects(h.rate({ task: "T-1", files: [], ...known }), /No files given/)
  await assert.rejects(h.rate({ task: "no good", files: [h.invoice], ...known }), /is not a task id/)
})

test("a rating before sizing asks for the size record", async () => {
  const h = await host()
  assert.match(await h.rate({ task: "T-1", files: [h.invoice], ...known }), /Required next: a size record\. Call task_size for T-1, or send scout "\[size\] T-1"\./)
  assert.match(await h.size({ task: "T-1", paths: h.small }), /call task_stakes for T-1\. Then worker "\[impl\] T-1"/)
})

test("a light task cannot be gathered", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(h.delegate("scout", "[gather] T-1 x"), /T-1 is light .* No gathering/)
  await assert.rejects(h.delegate("scout", "[gather] T-9 x"), /No size recorded for T-9/)
})

test("a heavy task asks the scout to reply, and the worker is not given a findings file", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-2", paths: h.large }), /^Load: files=11 repos=2 bytes=127000 approx_tokens=31750\nContext load: heavy\. Required next: scout "\[gather\] T-2" replies with the paths it read, what it found, and what it ruled out\. Then call task_complexity for T-2\./)
  await h.rate({ task: "T-2", files: [h.invoice, ...h.orders], ...known })
  await h.stakes({ task: "T-2", stakes: "low" })
  const gather = await h.delegate("scout", "[gather/deep] T-2 x")
  assert.equal(gather.description, `[gather] T-2 x · ${PROVIDER}/tier-cheap`)
  assert.equal(gather.model, `${PROVIDER}/tier-cheap`)
  assert.match(gather.prompt, /Do not write a file/)
  assert.match(gather.prompt, /Do not choose the repo, the size, or the next step/)
  assert.match(gather.prompt, /paths you read, what you found, and what you ruled out/)
  const first = await h.delegate("worker", "[impl/normal] T-2 x")
  assert.equal(first.model, `${PROVIDER}/tier-mid`)
  assert.doesNotMatch(first.prompt, /Context file|state\/context/)
  assert.equal(await exists(h.state("context", "T-2.md")), false)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

test("a heavy task without a size record is rejected", async () => {
  const h = await host()
  await assert.rejects(h.delegate("worker", "[impl/normal] T-2 x"), /No size recorded for T-2/)
  assert.equal(await exists(h.state("context", "T-2.md")), false)
})

test("three repos keep the gathering on the profile scout", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-3", paths: [...h.large, h.third] }), /repos=3 .*\nContext load: heavy\. Required next: scout "\[gather\/deep\] T-3"/)
  const gather = await h.delegate("scout", "[gather] T-3 x")
  assert.equal(gather.description, `[gather/deep] T-3 x · ${PROVIDER}/tier-cheap`)
  assert.equal(gather.model, `${PROVIDER}/tier-cheap`)
})

test("bad size input is refused", async () => {
  const h = await host()
  await assert.rejects(h.size({ task: "T-1", paths: [path.dirname(h.invoice)] }), /a directory: list its files/)
  await assert.rejects(h.size({ task: "T-1", paths: [h.invoice + ".missing"] }), /does not exist/)
  await assert.rejects(h.size({ task: "T-1", paths: [] }), /No files given/)
  await assert.rejects(h.size({ task: "../T-1", paths: h.small }), /is not a task id/)
})

test("repeating a call records nothing new", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  assert.match(await h.size({ task: "T-1", paths: [...h.small].reverse() }), /Already recorded\./)
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  assert.match(await h.rate({ task: "T-1", files: [h.invoice], ...known }), /Already recorded\./)
  const task = await readFile(await h.located("tasks", "T-1.md"), "utf8")
  assert.match(task, /"load":"light"/)
  assert.match(task, /"level":"low"/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
  assert.match(await h.rate({ task: "T-1", files: [h.invoice], cause_known: false, design_choice: false }), /^Complexity: high .*\n.*\nRecorded\./)
})

test("labels that are not gated still route", async () => {
  const h = await host()
  const size = await h.delegate("scout", "[size] T-7 what does it need")
  assert.equal(size.model, `${PROVIDER}/tier-cheap`)
  assert.match(size.prompt, /Task id: T-7\./)
  assert.match(size.prompt, /Do not choose the repo, the size, or the next step/)
  assert.equal((await h.delegate("scout", "[lookup] where is the retry limit")).model, `${PROVIDER}/tier-cheap`)
  assert.equal((await h.delegate("reviewer", "[review] T-7")).model, `${PROVIDER}/tier-strong#high`)
  await assert.rejects(h.delegate("worker", "do the thing"), /Start the description with one class label/)
  await assert.rejects(
    h.delegate("worker", "[fix] T-7"),
    /Start the description with one class label[\s\S]*delegate[\s\S]*allowAgents[\s\S]*discoverAgents/,
  )
  await assert.rejects(h.delegate("worker", "[azdo] T-7"), /delegate.*allowAgents.*discoverAgents/)
  await assert.rejects(h.delegate("worker", "[escalate] T-7"), /\[escalate\] needs a sessionID/)
})

test("a mapped [azdo] label sends that agent and keeps its model", async () => {
  const h = await host({
    delegate: { "[azdo]": "azdo" },
    discoverAgents: false,
    listedAgents: ["azdo"],
  })
  const sent = await h.delegate("worker", "[azdo] T-9 open the pull request")
  assert.equal(sent.agent, "azdo")
  assert.equal(sent.model, undefined)
  assert.equal(sent.description, "[azdo] T-9 open the pull request · azdo (mapped)")
  assert.match(await readFile(await h.located("tasks", "T-9.md"), "utf8"), /agent: azdo/)
  await assert.rejects(
    h.delegate("worker", "[fix] T-9"),
    /\[azdo\][\s\S]*delegate[\s\S]*allowAgents[\s\S]*discoverAgents/,
  )
})

test("follow-ups keep or change the child's model", async () => {
  const h = await host()
  const plain = await h.delegate("worker", "more detail please", { child: "ses_1" })
  assert.equal(plain.model, undefined)
  assert.equal(plain.description, "more detail please")
  const escalate = await h.delegate("worker", "[escalate] T-1", { child: "ses_1" })
  assert.equal(escalate.model, `${PROVIDER}/tier-mid`)
  // Follow-ups keep the existing session title; the model is not appended again.
  assert.equal(escalate.description, "[escalate] T-1")
})

test("a new child's description carries the routed model for the session title", async () => {
  const { titleWithModel } = await import("../src/routing/router.ts")
  assert.equal(titleWithModel("[review] T-1", `${PROVIDER}/tier-strong#high`), `[review] T-1 · ${PROVIDER}/tier-strong#high`)
  assert.equal(titleWithModel(`[review] T-1 · ${PROVIDER}/tier-strong#high`, `${PROVIDER}/tier-strong#high`), `[review] T-1 · ${PROVIDER}/tier-strong#high`)
  const h = await host()
  const size = await h.delegate("scout", "[size] T-7 what does it need")
  assert.equal(size.description, `[size] T-7 what does it need · ${PROVIDER}/tier-cheap`)
  const review = await h.delegate("reviewer", "[review] T-7")
  assert.equal(review.description, `[review] T-7 · ${PROVIDER}/tier-strong#high`)
  const pass = await host({ allowAgents: ["pr"], discoverAgents: false, listedAgents: ["pr"] })
  const sent = await pass.delegate("scout", "[agent/pr] T-8 draft the PR")
  assert.equal(sent.model, undefined)
  assert.equal(sent.description, "[agent/pr] T-8 draft the PR · pr (pass-through)")
})

test("review is unlimited and stays on the profile reviewer", async () => {
  const h = await host({ maxStrongPerSession: 1 })
  for (let i = 0; i < 5; i++) {
    assert.equal((await h.delegate("reviewer", `[review] T-${i}`)).model, `${PROVIDER}/tier-strong#high`)
  }
})

test("options override the defaults", async () => {
  const h = await host({ lowNeedsSize: false, lightMaxTokens: 100, lowMaxFiles: 1 })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/low] T-1 no size record")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(await h.rate({ task: "T-4", files: [h.invoice, h.tax], ...known }), /^Complexity: normal .*\nRequired next: a size record/)
  await assert.rejects(h.delegate("worker", "[impl/normal] T-4 x"), /No size recorded for T-4/)
  assert.match(await h.size({ task: "T-4", paths: h.small }), /Context load: heavy/)
  assert.equal((await h.delegate("scout", "[gather] T-4 x")).model, `${PROVIDER}/tier-cheap`)
})

test("narration names the route on the subagent result and the tool title while a tool runs", async () => {
  const h = await host()
  const seen = []
  const sized = await h.tools.task_size.execute({ task: "T-1", paths: h.small }, { progress: async (update) => seen.push(update.title) })
  assert.deepEqual(seen, ["task_size T-1"])
  assert.match(sized.metadata.title, /^Load: files=4 /)
  const sent = await h.delegate("scout", "[lookup] where is the retry limit")
  const result = { content: "Found it.", metadata: {} }
  await h.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: sent, result,
  })
  assert.match(result.metadata.title, /^Routed \[lookup\] via scout on profile balanced \(/)
  assert.match(result.content, /^Chief of staff: Routed \[lookup\] via scout on profile balanced \([\s\S]*\n\nFound it\.$/)
  const quiet = await host({ narrate: false })
  const plain = await quiet.tools.task_size.execute({ task: "T-1", paths: quiet.small })
  assert.equal(plain.metadata, undefined)
  await quiet.delegate("scout", "[lookup] x")
  assert.equal(quiet.at.hooks["execute.after"], undefined)
})

test("by default a task rated low still needs a size record", async () => {
  const h = await host()
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No size recorded for T-1/)
})

test("high stakes do not change the profile worker", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  assert.match(await h.stakes({ task: "T-1", stakes: "high" }), /^Stakes: high\nHigh stakes\. Stakes do not choose the model/)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.description, `[impl] T-1 x · ${PROVIDER}/tier-mid`)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  const record = await readFile(await h.located("tasks", "T-1.md"), "utf8")
  assert.match(record, /stakes: high/)
  assert.match(record, /tier: worker/)
  assert.match(record, new RegExp(`model: ${PROVIDER}/tier-mid`))
  assert.match(record, /corrected: impl\/low -> impl/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

test("an implement route does not wait for task_stakes", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(sent.description, /^\[impl\] T-1/)
})

test("complexity off still implements without task_stakes", async () => {
  const h = await host({ complexity: false })
  await h.size({ task: "T-1", paths: h.small })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("low stakes with low complexity still sends the profile worker", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  assert.match(await h.stakes({ task: "T-1", stakes: "low" }), /worker "\[impl\] T-1"/)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("low stakes with normal complexity still sends the worker", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: [...h.small, h.orders[0]] })
  await h.rate({ task: "T-1", files: [h.invoice, h.tax, h.orders[0]], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/normal] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  const record = await readFile(await h.located("tasks", "T-1.md"), "utf8")
  assert.match(record, /stakes: low/)
  assert.match(record, /tier: worker/)
  assert.match(record, /corrected: impl\/normal -> impl/)
})

test("a successful route records model, profile role and the impl rewrite", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.delegate("worker", "[impl/high] T-1 x")
  const record = await readFile(await h.located("tasks", "T-1.md"), "utf8")
  assert.match(record, /tier: worker/)
  assert.match(record, new RegExp(`model: ${PROVIDER}/tier-mid`))
  assert.match(record, /corrected: impl\/high -> impl/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

test("pending findings block escalate and repair until confirmed", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.delegate("worker", "[impl/low] T-1 x")
  const { upsertTask } = await import("../src/store/tasks.ts")
  const { openStore } = await import("../src/store/paths.ts")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { findings: "pending", review: "finished" })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 repair"), /Findings for T-1 are unconfirmed/)
  await assert.rejects(h.delegate("worker", "[escalate] T-1", { child: "ses_1" }), /Findings for T-1 are unconfirmed/)
  assert.match(await h.findings({ task: "T-1", findings: "confirmed", citations: "repos/app/src/billing/invoice.ts:12" }), /Findings: confirmed/)
  const sent = await h.delegate("worker", "[impl/low] T-1 repair")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  await upsertTask(store, "T-1", { findings: "not-reproduced" })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 again"), /Findings for T-1 were not reproduced/)
})

test("a delegate map sends a custom label to that agent and keeps its model", async () => {
  const h = await host({
    delegate: { "[pr]": { agent: "pr", work: false }, impl: "senior-worker" },
    listedAgents: ["pr", "senior-worker", "worker", "scout", "reviewer", "chief"],
  })
  const sent = await h.delegate("worker", "[pr] T-9 open the pull request")
  assert.equal(sent.agent, "pr")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.equal(sent.description, `[pr] T-9 open the pull request · pr (mapped) · ${PROVIDER}/tier-mid`)
  assert.equal(sent.prompt, "P")
  const record = await readFile(await h.located("tasks", "T-9.md"), "utf8")
  assert.match(record, /agent: pr/)
  assert.match(record, /tier: prCreator/)
  assert.match(record, new RegExp(`model: ${PROVIDER}/tier-mid`))
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], cause_known: false, design_choice: false })
  await h.stakes({ task: "T-1", stakes: "low" })
  const high = await h.delegate("worker", "[impl/high] T-1 x")
  assert.equal(high.agent, "senior-worker")
  assert.equal(high.model, `${PROVIDER}/tier-mid`)
  assert.equal(high.description, `[impl] T-1 x · senior-worker (mapped) · ${PROVIDER}/tier-mid`)
  assert.match(await readFile(await h.located("tasks", "T-1.md"), "utf8"), /agent: senior-worker/)
})

test("delegate work true attaches the brief and worktree notes like implement", async () => {
  const { fullHost } = await import("./harness.mjs")
  const h = await fullHost({
    sizing: false,
    complexity: false,
    delegate: { "[pr]": { agent: "pr", work: true } },
    discoverAgents: false,
    listedAgents: ["pr"],
  })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const sent = await h.delegate("worker", "[pr] T-1 ship it")
  assert.equal(sent.agent, "pr")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.equal(sent.description, `[pr] T-1 ship it · pr (mapped) · ${PROVIDER}/tier-mid`)
  assert.match(sent.prompt, /Brief:/)
  assert.match(sent.prompt, /Worktree:/)
  assert.match(sent.prompt, /Report:/)
  assert.match(sent.prompt, /Ref: cos-/)
  assert.match(await h.taskFile("T-1"), /agent: pr/)
})

test("agent pass-through is allowlisted and leaves the model alone", async () => {
  const h = await host({
    allowAgents: ["pr"],
    discoverAgents: false,
    listedAgents: ["pr"],
  })
  const sent = await h.delegate("scout", "[agent/pr] T-8 draft the PR")
  assert.equal(sent.agent, "pr")
  assert.equal(sent.model, undefined)
  assert.equal(sent.description, "[agent/pr] T-8 draft the PR · pr (pass-through)")
  assert.match(await readFile(await h.located("tasks", "T-8.md"), "utf8"), /agent: pr/)
  await assert.rejects(h.delegate("scout", "[agent/build] T-8 x"), /not allowlisted/)
})

test("discovery fills the pass-through allowlist from ctx.agent.list", async () => {
  const h = await host({
    discoverAgents: true,
    listedAgents: [
      { id: "pr", mode: "subagent", description: "Opens pull requests" },
      { id: "chief", mode: "primary" },
      { id: "hidden-bot", mode: "subagent", hidden: true },
      { id: "build", mode: "primary" },
    ],
  })
  const sent = await h.delegate("scout", "[agent/pr] T-2 open it")
  assert.equal(sent.agent, "pr")
  assert.equal(sent.model, undefined)
  await assert.rejects(h.delegate("scout", "[agent/build] T-2 x"), /not allowlisted/)
  await assert.rejects(h.delegate("scout", "[agent/hidden-bot] T-2 x"), /not allowlisted/)
})

test("a successful built-in route records the dispatched agent", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.delegate("worker", "[impl/low] T-1 x")
  assert.match(await readFile(await h.located("tasks", "T-1.md"), "utf8"), /agent: worker/)
})

test("startup warns when a mapped or allowlisted agent is missing from the agent list", async () => {
  const { agentWarnings } = await import("../src/routing/router.ts")
  const unit = agentWarnings(
    { delegate: { "[pr]": { agent: "pr", work: true }, "impl/high": "senior-worker" }, allowAgents: ["docs", "pr"] },
    [{ id: "pr" }, { id: "worker" }],
  )
  assert.equal(unit.length, 2)
  assert.match(unit[0], /Mapped agent "senior-worker" is not in the agent list \(looked up id "senior-worker"/)
  assert.match(unit[0], /available: .*pr/)
  assert.match(unit[1], /Allowlisted agent "docs" is not in the agent list \(looked up id "docs"/)
  assert.deepEqual(agentWarnings({ delegate: {}, allowAgents: [] }, []), [])
  // Case-insensitive match: do not warn when the list has a different casing.
  assert.deepEqual(
    agentWarnings({ delegate: { azdo: "azdo" }, allowAgents: ["Docs"] }, [{ id: "AZDO" }, { id: "docs" }]),
    [],
  )

  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    await host({
      delegate: { "[pr]": "missing-bot" },
      allowAgents: ["also-missing"],
      discoverAgents: false,
      listedAgents: ["worker"],
    })
    const text = heard.join("\n")
    assert.match(text, /Mapped agent "missing-bot" is not in the agent list \(looked up id "missing-bot"/)
    assert.match(text, /available: worker/)
    assert.match(text, /Allowlisted agent "also-missing" is not in the agent list/)
  } finally {
    console.warn = original
  }
})

test("mapped model pin beats the profile model and refuses a missing model", async () => {
  const pin = `${PROVIDER}/tier-cheap`
  const pinned = await host({
    delegate: { "[pr]": { agent: "pr", work: false, tier: "strong", model: pin } },
    listedAgents: ["pr"],
    narrate: true,
  })
  const sent = await pinned.delegate("worker", "[pr] T-9 open the pull request")
  assert.equal(sent.agent, "pr")
  assert.equal(sent.model, pin)
  assert.equal(sent.description, `[pr] T-9 open the pull request · pr (mapped) · ${pin}`)
  const narrated = { content: "Opened.", metadata: {} }
  await pinned.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: sent, result: narrated,
  })
  assert.match(narrated.metadata.title, /via pr \(mapped\) on pinned model/)

  const missing = await host({
    delegate: { "[pr]": { agent: "pr", work: false, tier: "mid", model: `${PROVIDER}/does-not-exist` } },
    listedAgents: ["pr"],
  })
  await assert.rejects(
    missing.delegate("worker", "[pr] T-1 x"),
    /Mapped model "github-copilot\/does-not-exist" is not in the model list/,
  )

  const badVariant = await host({
    delegate: { "[pr]": { agent: "pr", work: false, model: `${PROVIDER}/tier-mid#high` } },
    listedAgents: ["pr"],
  })
  await assert.rejects(
    badVariant.delegate("worker", "[pr] T-1 x"),
    /Mapped model "github-copilot\/tier-mid" has no variant "high"/,
  )
})

test("agents.map model is parsed from the grouped options shape", () => {
  resetConfigDeprecationWarnings()
  const cfg = resolveConfig({
    agents: {
      map: { docs: { agent: "docs", work: false, tier: "cheap", model: `${PROVIDER}/tier-wide` } },
    },
  })
  assert.deepEqual(parseDelegate(cfg.delegate).get("docs"), {
    agent: "docs",
    work: false,
    model: `${PROVIDER}/tier-wide`,
  })
})

test("narration and title tag mapped and pass-through agents", async () => {
  const { titleWithAgent } = await import("../src/routing/router.ts")
  assert.equal(titleWithAgent("[pr] T-1", "pr", "mapped"), "[pr] T-1 · pr (mapped)")
  assert.equal(titleWithAgent("[pr] T-1 · pr (mapped)", "pr", "mapped"), "[pr] T-1 · pr (mapped)")
  assert.equal(titleWithAgent("[agent/docs] T-1", "docs", "pass-through"), "[agent/docs] T-1 · docs (pass-through)")

  const mapped = await host({
    delegate: { "[pr]": { agent: "pr", work: false } },
    listedAgents: ["pr"],
    narrate: true,
  })
  const routed = await mapped.delegate("worker", "[pr] T-9 open the pull request")
  const result = { content: "Opened.", metadata: {} }
  await mapped.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: routed, result,
  })
  assert.match(result.metadata.title, /via pr \(mapped\) on profile balanced/)
  assert.match(result.content, /via pr \(mapped\) on profile balanced/)

  const pass = await host({
    allowAgents: ["pr"],
    discoverAgents: false,
    listedAgents: ["pr"],
    narrate: true,
  })
  const sent = await pass.delegate("scout", "[agent/pr] T-8 draft the PR")
  const after = { content: "Drafted.", metadata: {} }
  await pass.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: sent, result: after,
  })
  assert.match(after.metadata.title, /via pr \(pass-through\) on its agent model/)
  assert.equal(sent.description, "[agent/pr] T-8 draft the PR · pr (pass-through)")
})

test("profile model pick matches the underlying modelID and prefers the picker alias", async () => {
  const h = await host(
    {
      modelMeta: { "tier-cheap": { modelID: "claude-haiku-5.5" } },
    },
    ["tier-cheap", "tier-mid", "tier-strong"],
  )
  const sent = await h.delegate("scout", "[lookup] where is the retry limit")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
})

test("models.strictTiers refuse aborts setup when a profile model is missing", async () => {
  await assert.rejects(
    () => host({}, ["tier-cheap", "tier-mid"]),
    /models\.strictTiers is refuse.*missing|profile models are not live/,
  )
  // Empty live list stays a warning (providers may still be loading).
  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    await host({ strictTiers: "refuse" }, [])
    assert.match(heard.join("\n"), /live model list is empty/)
  } finally {
    console.warn = original
  }
})

test("route time fails closed when the profile worker is missing", async () => {
  const h = await host({ strictTiers: "off" }, ["tier-cheap", "tier-strong"])
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(
    h.delegate("worker", "[impl] T-1 x"),
    /Profile model ".*tier-mid" is not in the model list/,
  )
})

test("[escalate] uses the profile worker and a leftover map tier does not change it", async () => {
  const plain = await host()
  const escalate = await plain.delegate("worker", "[escalate] T-1", { child: "ses_1" })
  assert.equal(escalate.model, `${PROVIDER}/tier-mid`)

  const remapped = await host({
    delegate: { escalate: { agent: "worker", tier: "strong" } },
    listedAgents: ["worker"],
  })
  const same = await remapped.delegate("worker", "[escalate] T-1", { child: "ses_1" })
  assert.equal(same.model, `${PROVIDER}/tier-mid`)
  assert.equal(same.agent, "worker")
})
