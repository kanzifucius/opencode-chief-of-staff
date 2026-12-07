// Routing, sizing and the complexity rubric, with the other parts switched off: the plugin used for routing alone.
// Driven by a stub host: no OpenCode server and no model.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { PROVIDER, routingHost as host } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

test("registers both tools", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-1", paths: h.small }), /^Load: files=4 repos=2 bytes=1000 approx_tokens=250\nContext load: light\. No gathering\. Next: call task_complexity for T-1\./)
  assert.match(await h.rate({ task: "T-1", files: [h.invoice], ...known }), /^Complexity: low \(files=1 dirs=1 cause_known=yes design_choice=no\)\nNext: worker "\[impl\/low\] T-1"\./)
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
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
  assert.equal(sent.prompt, "P")
})

test("the implementation label is corrected to the recorded complexity", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  const up = await h.delegate("worker", "[impl/high] T-1 x")
  assert.equal(up.description, "[impl/low] T-1 x")
  assert.equal(up.model, `${PROVIDER}/tier-cheap`)
  await h.size({ task: "T-2", paths: h.large.slice(0, 6) })
  await h.rate({ task: "T-2", files: [h.invoice, h.orders[0], h.orders[1]], ...known })
  const down = await h.delegate("worker", "[impl/low] T-2 x")
  assert.equal(down.description, "[impl/normal] T-2 x")
  assert.equal(down.model, `${PROVIDER}/tier-mid`)
  const corrected = (await h.log()).filter((entry) => entry.corrected).map((entry) => entry.corrected)
  assert.deepEqual(corrected, ["impl/high -> impl/low", "impl/low -> impl/normal"])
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
  const record = JSON.parse(await readFile(path.join(h.home, "state/complexity/T-1.json"), "utf8"))
  assert.equal(record.level, "low")
  assert.equal(record.files, 1)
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
  assert.match(await h.size({ task: "T-1", paths: h.small }), /Next: worker "\[impl\/low\] T-1"\./)
})

test("a light task cannot be gathered", async () => {
  const h = await host()
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(h.delegate("scout", "[gather] T-1 x"), /T-1 is light .* No gathering/)
  await assert.rejects(h.delegate("scout", "[gather] T-9 x"), /No size recorded for T-9/)
})

test("a heavy task is gathered before it is implemented", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-2", paths: h.large }), /^Load: files=11 repos=2 bytes=127000 approx_tokens=31750\nContext load: heavy\. Required next: scout "\[gather\] T-2" to write state\/context\/T-2\.md\. Then call task_complexity for T-2\./)
  await h.rate({ task: "T-2", files: [h.invoice, ...h.orders], ...known })
  await assert.rejects(h.delegate("worker", "[impl/normal] T-2 x"), /T-2 is heavy .* does not exist\. Send scout "\[gather\] T-2" first\./)
  const gather = await h.delegate("scout", "[gather/deep] T-2 x")
  assert.equal(gather.description, "[gather] T-2 x")
  assert.equal(gather.model, `${PROVIDER}/tier-wide`)
  assert.match(gather.prompt, /Write the context file to .*state\/context\/T-2\.md\. The sized file list is in .*state\/size\/T-2\.json\./)
  const file = await h.context("T-2")
  const first = await h.delegate("worker", "[impl/normal] T-2 x")
  assert.equal(first.model, `${PROVIDER}/tier-mid`)
  assert.match(first.prompt, /Context file: .*state\/context\/T-2\.md\. Read it first/)
  await h.delegate("worker", "[impl/normal] T-2 again")
  assert.equal(await readFile(file, "utf8"), "# Context\n\nLoad: files=11 repos=2 bytes=127000 approx_tokens=31750\n")
})

test("a heavy task with no rating is rejected before its context file is touched", async () => {
  const h = await host()
  await h.size({ task: "T-2", paths: h.large })
  const file = await h.context("T-2")
  await assert.rejects(h.delegate("worker", "[impl/normal] T-2 x"), /No complexity recorded for T-2/)
  assert.equal(await readFile(file, "utf8"), "# Context\n")
})

test("three repos send the gathering to the mid tier", async () => {
  const h = await host()
  assert.match(await h.size({ task: "T-3", paths: [...h.large, h.third] }), /repos=3 .*\nContext load: heavy\. Required next: scout "\[gather\/deep\] T-3"/)
  const gather = await h.delegate("scout", "[gather] T-3 x")
  assert.equal(gather.description, "[gather/deep] T-3 x")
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
  assert.deepEqual((await h.log()).map((entry) => entry.event), ["size", "complexity"])
  assert.match(await h.rate({ task: "T-1", files: [h.invoice], cause_known: false, design_choice: false }), /^Complexity: high .*\n.*\nRecorded\./)
})

test("labels that are not gated still route", async () => {
  const h = await host()
  const size = await h.delegate("scout", "[size] T-7 what does it need")
  assert.equal(size.model, `${PROVIDER}/tier-cheap`)
  assert.match(size.prompt, /Task id: T-7\.$/)
  assert.equal((await h.delegate("scout", "[lookup] where is the retry limit")).model, `${PROVIDER}/tier-cheap`)
  assert.equal((await h.delegate("reviewer", "[review] T-7")).model, `${PROVIDER}/tier-strong#high`)
  await assert.rejects(h.delegate("worker", "do the thing"), /Start the description with one class label/)
  await assert.rejects(h.delegate("worker", "[fix] T-7"), /Start the description with one class label/)
  await assert.rejects(h.delegate("worker", "[escalate] T-7"), /\[escalate\] needs a sessionID/)
})

test("follow-ups keep or change the child's model", async () => {
  const h = await host()
  const plain = await h.delegate("worker", "more detail please", { child: "ses_1" })
  assert.equal(plain.model, undefined)
  assert.equal((await h.delegate("worker", "[escalate] T-1", { child: "ses_1" })).model, `${PROVIDER}/tier-strong#high`)
})

test("the strong tier is capped per chief session", async () => {
  const h = await host()
  for (let i = 0; i < 3; i++) await h.delegate("reviewer", `[review] T-${i}`)
  await assert.rejects(h.delegate("reviewer", "[review] T-3"), /Strong-tier limit of 3 reached/)
  assert.equal((await h.delegate("reviewer", "[review] T-3", { parent: "another-chief" })).model, `${PROVIDER}/tier-strong#high`)
})

test("a missing model falls to the next entry in its tier", async () => {
  const noWide = await host({}, ["tier-cheap", "tier-mid", "tier-strong"])
  await noWide.size({ task: "T-2", paths: noWide.large })
  assert.equal((await noWide.delegate("scout", "[gather] T-2 x")).model, `${PROVIDER}/tier-mid`)
  assert.equal((await noWide.log()).at(-1).fallback, 4)
  const noStrong = await host({}, ["tier-cheap", "tier-mid"])
  assert.equal((await noStrong.delegate("reviewer", "[review] T-1")).model, `${PROVIDER}/tier-mid`)
  const none = await host({}, [])
  await assert.rejects(none.delegate("scout", "[lookup] x"), /No model in tier "cheap" is available\. Tried: /)
})

test("options override the defaults", async () => {
  const h = await host({ lowNeedsSize: false, lightMaxTokens: 100, lowMaxFiles: 1, maxStrongPerSession: 1, tiers: { cheap: [`${PROVIDER}/tier-mid`] } })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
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
  const h = await host({ tiers: { cheap: [`${PROVIDER}/tier-cheep`, `${PROVIDER}/tier-cheap`] } })
  const entry = (await h.log()).find((event) => event.event === "models")
  assert.ok(entry)
  assert.match(entry.warnings.join("\n"), /tier-cheep/)
  assert.match(entry.warnings.join("\n"), /not in the model list/)
  assert.match(entry.warnings.join("\n"), /Did you mean .*tier-cheap/)
  const ok = await host()
  const quiet = await readFile(path.join(ok.home, "state/routing.jsonl"), "utf8").catch(() => "")
  assert.equal(quiet.includes('"event":"models"'), false)
  const variant = await host({ tiers: { strong: [`${PROVIDER}/tier-strong#hight`] } })
  assert.match((await variant.log()).find((event) => event.event === "models").warnings.join("\n"), /no variant "hight"/)
})

test("by default a task rated low still needs a size record", async () => {
  const h = await host()
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No size recorded for T-1/)
})
