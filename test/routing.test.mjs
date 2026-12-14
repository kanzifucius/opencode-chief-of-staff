// Routing, sizing and the complexity rubric, with the other parts switched off: the plugin used for routing alone.
// Driven by a stub host: no OpenCode server and no model.
import assert from "node:assert/strict"
import { access, readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { parseDelegate, resetConfigDeprecationWarnings, resolveConfig } from "../src/config/resolve.ts"
import { PROVIDER, routingHost } from "./harness.mjs"

// This file still covers the label table until that router is removed.
const host = (options = {}, models) =>
  routingHost(
    {
      ...options,
      models: {
        routing: "tiers",
        ...(options.models && typeof options.models === "object" ? options.models : {}),
      },
    },
    models,
  )

const exists = (p) => access(p).then(() => true, () => false)

const known = { cause_known: true, design_choice: false }

test("registers both tools", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-1", paths: h.small }), /^Load: files=4 repos=2 bytes=1000 approx_tokens=250\nContext load: light\. No gathering\. Next: call task_complexity for T-1\./)
  assert.match(
    await h.rate({ task: "T-1", files: [h.invoice], ...known }),
    /^Complexity: low \(files=1 dirs=1 cause_known=yes design_choice=no\)\nNext: call task_stakes for T-1\. If stakes are low, implement yourself/,
  )
})

test("an implementation needs a task id, a size record and a complexity record", async () => {
  const h = await host()
  await assert.rejects(h.delegate("worker", "[impl/normal]"), /Put the task id straight after the label/)
  // The first word after the label is the task id, whatever it is.
  await assert.rejects(h.delegate("worker", "[impl/normal] fix the rounding"), /No size recorded for fix/)
  await assert.rejects(h.delegate("worker", "[impl/normal] T-1 x"), /No size recorded for T-1/)
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(h.delegate("worker", "[impl/normal] T-1 x"), /No complexity recorded for T-1/)
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No stakes recorded for T-1\. Call task_stakes/)
  await h.stakes({ task: "T-1", stakes: "high" })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.equal(sent.prompt, "P")
})

test("the implementation label is corrected to the recorded complexity", async () => {
  const h = await host({ chiefSelfImpl: false })
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const up = await h.delegate("worker", "[impl/high] T-1 x")
  assert.equal(up.description, `[impl/low] T-1 x · ${PROVIDER}/tier-cheap`)
  assert.equal(up.model, `${PROVIDER}/tier-cheap`)
  await h.size({ task: "T-2", paths: h.large.slice(0, 6) })
  await h.rate({ task: "T-2", files: [h.invoice, h.orders[0], h.orders[1]], ...known })
  await h.stakes({ task: "T-2", stakes: "low" })
  const down = await h.delegate("worker", "[impl/low] T-2 x")
  assert.equal(down.description, `[impl/normal] T-2 x · ${PROVIDER}/tier-mid`)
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
  const record = await readFile(h.state("tasks", "T-1.md"), "utf8")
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
  assert.match(await h.size({ task: "T-1", paths: h.small }), /call task_stakes for T-1\. If stakes are low, implement yourself/)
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
  assert.equal(gather.description, `[gather] T-2 x · ${PROVIDER}/tier-wide`)
  assert.equal(gather.model, `${PROVIDER}/tier-wide`)
  assert.match(gather.prompt, /Do not write a file/)
  assert.match(gather.prompt, /Do not choose the repo, the size, or the next step/)
  assert.match(gather.prompt, /paths you read, what you found, and what you ruled out/)
  const first = await h.delegate("worker", "[impl/normal] T-2 x")
  assert.equal(first.model, `${PROVIDER}/tier-mid`)
  assert.doesNotMatch(first.prompt, /Context file|state\/context/)
  assert.equal(await exists(h.state("context", "T-2.md")), false)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

test("a heavy task with no rating is rejected and no findings file is written", async () => {
  const h = await host()
  await h.size({ task: "T-2", paths: h.large })
  await assert.rejects(h.delegate("worker", "[impl/normal] T-2 x"), /No complexity recorded for T-2/)
  assert.equal(await exists(h.state("context", "T-2.md")), false)
})

test("three repos send the gathering to the mid tier", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-3", paths: [...h.large, h.third] }), /repos=3 .*\nContext load: heavy\. Required next: scout "\[gather\/deep\] T-3"/)
  const gather = await h.delegate("scout", "[gather] T-3 x")
  assert.equal(gather.description, `[gather/deep] T-3 x · ${PROVIDER}/tier-mid`)
  assert.equal(gather.model, `${PROVIDER}/tier-mid`)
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
  const task = await readFile(h.state("tasks", "T-1.md"), "utf8")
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
  assert.match(await readFile(h.state("tasks", "T-9.md"), "utf8"), /agent: azdo/)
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
  assert.equal(escalate.model, `${PROVIDER}/tier-strong#high`)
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

test("the strong tier is unlimited by default", async () => {
  const h = await host()
  for (let i = 0; i < 5; i++) {
    assert.equal((await h.delegate("reviewer", `[review] T-${i}`)).model, `${PROVIDER}/tier-strong#high`)
  }
})

test("the strong tier can be capped per chief session", async () => {
  const h = await host({ maxStrongPerSession: 3 })
  for (let i = 0; i < 3; i++) await h.delegate("reviewer", `[review] T-${i}`)
  await assert.rejects(h.delegate("reviewer", "[review] T-3"), /Strong-tier limit of 3 reached/)
  assert.equal((await h.delegate("reviewer", "[review] T-3", { parent: "another-chief" })).model, `${PROVIDER}/tier-strong#high`)
})

test("a configured review tier is preferred over strong and skips the strong cap", async () => {
  const h = await host({ tiers: { review: [`${PROVIDER}/tier-wide`] } })
  const sent = await h.delegate("reviewer", "[review] T-1")
  assert.equal(sent.model, `${PROVIDER}/tier-wide`)
  for (let i = 0; i < 3; i++) await h.delegate("reviewer", `[review] T-r${i}`)
  assert.equal((await h.delegate("reviewer", "[review] T-still")).model, `${PROVIDER}/tier-wide`)
  assert.match(await h.taskFile("T-1"), /^tier: review$/m)
})

test("a review tier with no live models falls back to strong", async () => {
  const h = await host({ tiers: { review: [`${PROVIDER}/other-family`] }, narrate: true })
  const sent = await h.delegate("reviewer", "[review] T-1")
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`)
  const after = { tool: "subagent", id: "c1", status: "completed", result: { content: "ok", metadata: {} } }
  await h.at.hooks["execute.after"](after)
  assert.match(String(after.result.content), /independence unverified/)
  assert.match(await h.taskFile("T-1"), /independence unverified/)
})

test("a missing tier variant is skipped rather than sent as the base model", async () => {
  const fallback = await host(
    { tiers: { strong: [`${PROVIDER}/tier-mid#high`, `${PROVIDER}/tier-cheap`] } },
    ["tier-cheap", "tier-mid", "tier-strong"],
  )
  const sent = await fallback.delegate("reviewer", "[review] T-1")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
  assert.match(await fallback.taskFile("T-1"), new RegExp(`model: ${PROVIDER}/tier-cheap`))

  const none = await host(
    { tiers: { strong: [`${PROVIDER}/tier-mid#high`] }, strictTiers: "off" },
    ["tier-mid"],
  )
  await assert.rejects(
    none.delegate("reviewer", "[review] T-2"),
    /No model in tier "strong" is available.*Missing variants: .*tier-mid#high/,
  )
})

test("a missing model falls to the next entry in its tier", async () => {
  const noWide = await host({}, ["tier-cheap", "tier-mid", "tier-strong"])
  await noWide.size({ task: "T-2", paths: noWide.large })
  assert.equal((await noWide.delegate("scout", "[gather] T-2 x")).model, `${PROVIDER}/tier-mid`)
  // Soft startup so a wholly missing strong tier can still exercise route-time failure.
  // Default strong entries all request #high, so a live tier-mid without that variant is not sent.
  const noStrong = await host({ strictTiers: "off" }, ["tier-cheap", "tier-mid"])
  await assert.rejects(
    noStrong.delegate("reviewer", "[review] T-1"),
    /No model in tier "strong" is available.*Missing variants: .*tier-mid#high/,
  )
  const none = await host({}, [])
  await assert.rejects(none.delegate("scout", "[lookup] x"), /No model in tier "cheap" is available\. Tried: /)
})

test("options override the defaults", async () => {
  const h = await host({ chiefSelfImpl: false, lowNeedsSize: false, lightMaxTokens: 100, lowMaxFiles: 1, maxStrongPerSession: 1, tiers: { cheap: [`${PROVIDER}/tier-mid`] } })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/low] T-1 no size record")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(await h.rate({ task: "T-4", files: [h.invoice, h.tax], ...known }), /^Complexity: normal .*\nRequired next: a size record/)
  await assert.rejects(h.delegate("worker", "[impl/normal] T-4 x"), /No size recorded for T-4/)
  assert.match(await h.size({ task: "T-4", paths: h.small }), /Context load: heavy/)
  assert.equal((await h.delegate("scout", "[gather] T-4 x")).model, `${PROVIDER}/tier-wide`)
  await h.delegate("reviewer", "[review] T-4")
  await assert.rejects(h.delegate("reviewer", "[review] T-4 again"), /Strong-tier limit of 1 reached/)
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
  assert.match(result.metadata.title, /^Routed \[lookup\] via scout on cheap \(/)
  assert.match(result.content, /^Chief of staff: Routed \[lookup\] via scout on cheap \([\s\S]*\n\nFound it\.$/)
  const quiet = await host({ narrate: false })
  const plain = await quiet.tools.task_size.execute({ task: "T-1", paths: quiet.small })
  assert.equal(plain.metadata, undefined)
  await quiet.delegate("scout", "[lookup] x")
  assert.equal(quiet.at.hooks["execute.after"], undefined)
})

test("startup warns about a tier model that is missing or mistyped", async () => {
  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    await host({ tiers: { cheap: [`${PROVIDER}/tier-cheep`, `${PROVIDER}/tier-cheap`] } })
    const text = heard.join("\n")
    assert.match(text, /looked up ".*tier-cheep"/)
    assert.match(text, /not in the live model list/)
    assert.match(text, /available: .*tier-cheap/)
    assert.match(text, /Did you mean .*tier-cheap/)
    const before = heard.length
    const ok = await host()
    assert.equal(heard.length, before)
    assert.equal(await exists(ok.state("routing.jsonl")), false)
    await host({ tiers: { strong: [`${PROVIDER}/tier-strong#hight`] } })
    assert.match(heard.join("\n"), /no variant "hight"/)
  } finally {
    console.warn = original
  }
})

test("by default a task rated low still needs a size record", async () => {
  const h = await host()
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No size recorded for T-1/)
})

test("high stakes raises cheap implement work to mid", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  assert.match(await h.stakes({ task: "T-1", stakes: "high" }), /^Stakes: high\nHigh stakes/)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.description, `[impl/low] T-1 x · ${PROVIDER}/tier-mid`)
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  const record = await readFile(h.state("tasks", "T-1.md"), "utf8")
  assert.match(record, /stakes: high/)
  assert.match(record, /tier: mid/)
  assert.match(record, new RegExp(`model: ${PROVIDER}/tier-mid`))
  assert.match(record, /corrected: cheap -> mid \(high stakes\)/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

test("an implement route refuses until task_stakes is set when complexity is on", async () => {
  const h = await host({ chiefSelfImpl: false })
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /No stakes recorded for T-1\. Call task_stakes with low or high/,
  )
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
  assert.match(await h.taskFile("T-1"), /stakes: low/)
})

test("complexity off still implements without task_stakes", async () => {
  const h = await host({ complexity: false })
  await h.size({ task: "T-1", paths: h.small })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
})

test("low stakes with low complexity refuses the worker when chiefSelfImpl is on", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  assert.match(await h.stakes({ task: "T-1", stakes: "low" }), /Implement yourself for T-1/)
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /T-1 is simple \(complexity low, stakes low\)\. Implement it yourself/,
  )
})

test("low stakes with normal complexity still sends the worker", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: [...h.small, h.orders[0]] })
  await h.rate({ task: "T-1", files: [h.invoice, h.tax, h.orders[0]], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/normal] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  const record = await readFile(h.state("tasks", "T-1.md"), "utf8")
  assert.match(record, /stakes: low/)
  assert.match(record, /tier: mid/)
  assert.doesNotMatch(record, /corrected:/)
})

test("chiefSelfImpl off still sends a worker for low complexity and low stakes", async () => {
  const h = await host({ chiefSelfImpl: false })
  await h.size({ task: "T-1", paths: h.small })
  assert.match(await h.rate({ task: "T-1", files: [h.invoice], ...known }), /Next: worker "\[impl\/low\] T-1"\./)
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
})

test("a successful route records model, tier and label correction on the task", async () => {
  const h = await host({ chiefSelfImpl: false })
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.delegate("worker", "[impl/high] T-1 x")
  const record = await readFile(h.state("tasks", "T-1.md"), "utf8")
  assert.match(record, /tier: cheap/)
  assert.match(record, new RegExp(`model: ${PROVIDER}/tier-cheap`))
  assert.match(record, /corrected: impl\/high -> impl\/low/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

test("pending findings block escalate and repair until confirmed", async () => {
  const h = await host({ chiefSelfImpl: false })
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
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
  await upsertTask(store, "T-1", { findings: "not-reproduced" })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 again"), /Findings for T-1 were not reproduced/)
})

test("a delegate map sends a custom label to that agent and keeps its model", async () => {
  const h = await host({
    delegate: { "[pr]": { agent: "pr", work: false }, "impl/high": "senior-worker" },
    listedAgents: ["pr", "senior-worker", "worker", "scout", "reviewer", "chief"],
  })
  const sent = await h.delegate("worker", "[pr] T-9 open the pull request")
  assert.equal(sent.agent, "pr")
  assert.equal(sent.model, undefined)
  assert.equal(sent.description, "[pr] T-9 open the pull request · pr (mapped)")
  assert.equal(sent.prompt, "P")
  const record = await readFile(h.state("tasks", "T-9.md"), "utf8")
  assert.match(record, /agent: pr/)
  assert.doesNotMatch(record, /tier:/)
  assert.doesNotMatch(record, /model:/)
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], cause_known: false, design_choice: false })
  await h.stakes({ task: "T-1", stakes: "low" })
  const high = await h.delegate("worker", "[impl/high] T-1 x")
  assert.equal(high.agent, "senior-worker")
  assert.equal(high.model, `${PROVIDER}/tier-strong#high`)
  assert.equal(high.description, `[impl/high] T-1 x · senior-worker (mapped) · ${PROVIDER}/tier-strong#high`)
  assert.match(await readFile(h.state("tasks", "T-1.md"), "utf8"), /agent: senior-worker/)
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
  assert.match(await readFile(h.state("tasks", "T-8.md"), "utf8"), /agent: pr/)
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
  const h = await host({ chiefSelfImpl: false })
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.delegate("worker", "[impl/low] T-1 x")
  assert.match(await readFile(h.state("tasks", "T-1.md"), "utf8"), /agent: worker/)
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

test("mapped model pin beats tier and refuses a missing model", async () => {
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
    tier: "cheap",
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
  assert.match(result.metadata.title, /via pr \(mapped\) on its agent model/)
  assert.match(result.content, /via pr \(mapped\) on its agent model/)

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

test("modelWarnings reports looked-up refs, available models, and empty tiers", async () => {
  const { modelWarnings } = await import("../src/routing/router.ts")
  const listed = [
    { providerID: PROVIDER, id: "tier-cheap", variants: [] },
    { providerID: PROVIDER, id: "tier-mid", modelID: "claude-sonnet-5.5", variants: [{ id: "medium" }] },
  ]
  const cfg = resolveConfig({
    tiers: {
      cheap: [`${PROVIDER}/tier-cheep`],
      mid: [`${PROVIDER}/tier-mid#medium`],
      strong: [`${PROVIDER}/missing-strong`],
      wide: [`${PROVIDER}/claude-sonnet-5.5`],
      review: [`${PROVIDER}/missing-review`],
    },
  })
  const { warnings, emptyTiers, emptyRequiredTiers } = modelWarnings(cfg, listed)
  assert.deepEqual(emptyTiers.sort(), ["cheap", "review", "strong"])
  assert.deepEqual(emptyRequiredTiers.sort(), ["cheap", "strong"])
  assert.match(warnings.join("\n"), /Tier "cheap": looked up ".*tier-cheep"/)
  assert.match(warnings.join("\n"), /available: .*tier-cheap/)
  assert.match(warnings.join("\n"), /Tier "strong": looked up ".*missing-strong"/)
  assert.equal(warnings.some((line) => line.includes('Tier "mid"') && line.includes("not in")), false)
  assert.equal(warnings.some((line) => line.includes('Tier "wide"') && line.includes("not in")), false)

  const empty = modelWarnings(cfg, [])
  assert.deepEqual(empty.emptyTiers, [])
  assert.deepEqual(empty.emptyRequiredTiers, [])
  assert.match(empty.warnings[0], /live model list is empty/)
})

test("tier pick matches underlying modelID and prefers the picker alias", async () => {
  const h = await host(
    {
      tiers: { cheap: [`${PROVIDER}/claude-haiku-5.5`] },
      modelMeta: { "tier-cheap": { modelID: "claude-haiku-5.5" } },
    },
    ["tier-cheap", "tier-mid"],
  )
  const sent = await h.delegate("scout", "[lookup] where is the retry limit")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
})

test("models.strictTiers refuse aborts setup when a required tier has no live model", async () => {
  await assert.rejects(
    () =>
      host({
        tiers: { cheap: [`${PROVIDER}/does-not-exist`] },
        strictTiers: "refuse",
      }),
    /models\.strictTiers is refuse.*cheap/,
  )
  // Default is refuse — same abort without passing the option.
  await assert.rejects(
    () => host({ tiers: { cheap: [`${PROVIDER}/does-not-exist`] } }),
    /models\.strictTiers is refuse.*cheap/,
  )
  // Empty review alone does not abort (optional tier).
  const reviewOnly = await host({
    tiers: { review: [`${PROVIDER}/other-family`] },
    strictTiers: "refuse",
  })
  assert.ok(reviewOnly)
  // Empty live list stays a warning (providers may still be loading).
  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    await host({ strictTiers: "refuse", tiers: { cheap: [`${PROVIDER}/tier-cheap`] } }, [])
    assert.match(heard.join("\n"), /live model list is empty/)
  } finally {
    console.warn = original
  }
})

test("route time fails closed when every entry in the tier list is missing", async () => {
  // Opt out of startup refuse so this case can exercise route-time failure.
  const h = await host({
    tiers: { cheap: [`${PROVIDER}/gone-a`, `${PROVIDER}/gone-b`] },
    strictTiers: "off",
  })
  await assert.rejects(
    h.delegate("scout", "[lookup] x"),
    /No model in tier "cheap" is available\. Tried: .*gone-a.* \(available: /,
  )
})

test("[escalate] uses strong by default and agents.map can retier it", async () => {
  const plain = await host()
  const escalate = await plain.delegate("worker", "[escalate] T-1", { child: "ses_1" })
  assert.equal(escalate.model, `${PROVIDER}/tier-strong#high`)

  const remapped = await host({
    delegate: { escalate: { agent: "worker", tier: "mid" } },
    listedAgents: ["worker"],
  })
  const mid = await remapped.delegate("worker", "[escalate] T-1", { child: "ses_1" })
  assert.equal(mid.model, `${PROVIDER}/tier-mid`)
  assert.equal(mid.agent, "worker")
})
