// Compact sub-repo maps: [map] routing, repo_map line cap, and navigation notes.
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { PROVIDER, routingHost as host } from "./harness.mjs"

test("[map] needs a repo name and routes on the profile scout model", async () => {
  const h = await host()
  await assert.rejects(h.delegate("scout", "[map]"), /Put the repo name straight after the label/)
  const sent = await h.delegate("scout", "[map] app")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
  assert.match(sent.prompt, /Repo: app at/)
  assert.match(sent.prompt, /call repo_map/)
  assert.match(sent.prompt, /at most 300 lines/)
  assert.match(sent.prompt, /wiki\/maps\/app\.md/)
  assert.equal(await readFile(await h.located("tasks", "app.md"), "utf8").then(() => true, () => false), false)
})

test("repo_map writes wiki/maps/<repo>.md and rejects over the line cap", async () => {
  const h = await host()
  const compact = ["# app", "", "## Layout", "- src/", "## Entry points", "- src/billing/invoice.ts"].join("\n")
  assert.match(await h.map({ repo: "app", content: compact }), /Map: app \(6 lines\) → wiki\/maps\/app\.md/)
  assert.equal(await readFile(path.join(h.home, "wiki/maps/app.md"), "utf8"), `${compact}\n`)
  assert.match(await h.map({ repo: "app", content: compact }), /Already recorded/)

  await assert.rejects(h.map({ repo: "app", content: "" }), /Map for app is empty/)
  await assert.rejects(h.map({ repo: "bad name", content: compact }), /is not a repo name/)
  const over = Array.from({ length: 301 }, (_, i) => `line ${i + 1}`).join("\n")
  await assert.rejects(h.map({ repo: "app", content: over }), /301 lines; the limit is 300/)
})

