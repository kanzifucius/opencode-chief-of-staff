// /profile shows and switches the session profile. Routing reads that override.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { loadTask, upsertTask } from "../src/store/tasks.ts"
import { PROVIDER, fullHost, routingHost as host } from "./harness.mjs"

const profiles = {
  economy: {
    chief: `${PROVIDER}/tier-mid`,
    scout: `${PROVIDER}/tier-cheap`,
    worker: `${PROVIDER}/tier-mid`,
    reviewer: `${PROVIDER}/tier-strong`,
  },
  balanced: {
    chief: `${PROVIDER}/tier-strong`,
    scout: `${PROVIDER}/tier-cheap`,
    worker: `${PROVIDER}/tier-mid`,
    reviewer: `${PROVIDER}/tier-strong#high`,
  },
  careful: {
    chief: `${PROVIDER}/tier-strong#high`,
    scout: `${PROVIDER}/tier-mid`,
    worker: `${PROVIDER}/tier-strong#high`,
    reviewer: `${PROVIDER}/tier-strong`,
  },
}

const profileModels = {
  routing: "profile",
  profile: "balanced",
  profileOrder: ["economy", "balanced", "careful"],
  profiles,
}

async function profileHost(options = {}) {
  return host({ tasks: true, chiefSelfImpl: false, models: profileModels, ...options })
}

test("/profile registers when features.init is off", async () => {
  const h = await profileHost()
  assert.equal(typeof h.commands.profile?.execute, "function")
})

test("/profile with no argument shows the models.profile and its role models", async () => {
  const h = await profileHost()
  const reply = await h.runCommand("profile")
  assert.equal(reply.delivery, "steer")
  const text = reply.text
  assert.match(text, /^Active profile: balanced$/m)
  assert.match(text, new RegExp(`^chief: ${PROVIDER}/tier-strong$`, "m"))
  assert.match(text, new RegExp(`^scout: ${PROVIDER}/tier-cheap$`, "m"))
  assert.match(text, new RegExp(`^worker: ${PROVIDER}/tier-mid$`, "m"))
  assert.match(text, new RegExp(`^reviewer: ${PROVIDER}/tier-strong#high$`, "m"))
  assert.match(text, new RegExp(`^prCreator: ${PROVIDER}/tier-mid$`, "m"))
  assert.match(text, /^profileOrder: economy, balanced, careful$/m)
})

test("/profile <name> switches this session and leaves another session on models.profile", async () => {
  const h = await profileHost()
  const switched = (await h.runCommand("profile", "chief", "economy")).text
  assert.match(switched, /Switched this session to profile "economy"/)
  assert.match(switched, /^Active profile: economy$/m)
  assert.match(switched, new RegExp(`^chief: ${PROVIDER}/tier-mid$`, "m"))
  const stored = JSON.parse(await readFile(path.join(h.home, h.stateDir, "profiles", "chief.json"), "utf8"))
  assert.equal(stored.profile, "economy")
  assert.match((await h.runCommand("profile")).text, /^Active profile: economy$/m)
  assert.match((await h.runCommand("profile", "other-chief")).text, /^Active profile: balanced$/m)
  const lookup = await h.delegate("scout", "[lookup] T-1 x")
  assert.equal(lookup.model, `${PROVIDER}/tier-cheap`)
  await h.size({ task: "T-1", paths: h.small })
  const sent = await h.delegate("worker", "[impl] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.equal((await loadTask(openStore(h.home, h.stateDir), "T-1"))?.routeProfile, "economy")
  const other = await h.delegate("scout", "[lookup] T-2 x", { parent: "other-chief" })
  assert.equal(other.model, `${PROVIDER}/tier-cheap`)
})

test("an unknown profile is refused with the valid list and the session stays put", async () => {
  const h = await profileHost()
  const text = (await h.runCommand("profile", "chief", "nope")).text
  assert.equal(text, 'Unknown profile "nope". Valid profiles: economy, balanced, careful.')
  assert.match((await h.runCommand("profile")).text, /^Active profile: balanced$/m)
})

test("extra arguments are refused with the valid list", async () => {
  const h = await profileHost()
  const text = (await h.runCommand("profile", "chief", "economy careful")).text
  assert.match(text, /Valid profiles: economy, balanced, careful/)
  assert.match((await h.runCommand("profile")).text, /^Active profile: balanced$/m)
})

test("a leftover models.routing of tiers still shows the active profile", async () => {
  const h = await host({ models: { ...profileModels, routing: "tiers" } })
  const text = (await h.runCommand("profile")).text
  assert.match(text, /^Active profile: balanced$/m)
  assert.doesNotMatch(text, /refused|models\.routing is "tiers"/)
})

test("a chief mismatch after /profile warns on lookup and still refuses implement", async () => {
  const h = await profileHost()
  await h.runCommand("profile", "chief", "economy")
  h.world.sessionModels.chief = { providerID: PROVIDER, id: "tier-strong" }
  const lookup = await h.delegate("scout", "[lookup] T-1 x")
  assert.equal(lookup.model, `${PROVIDER}/tier-cheap`)
  const after = { tool: "subagent", id: "c1", status: "completed", result: { content: "ok", metadata: {} } }
  await h.at.hooks["execute.after"](after)
  assert.match(String(after.result.content), /Chief model mismatch.*economy.*tier-mid.*run \/profile/)
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(
    h.delegate("worker", "[impl] T-1 x"),
    /Chief model mismatch.*economy.*tier-mid.*run \/profile/,
  )
})

test("a failed verify escalates from the session profile", async () => {
  const h = await profileHost()
  await h.runCommand("profile", "chief", "economy")
  await h.size({ task: "T-1", paths: h.small })
  const first = await h.delegate("worker", "[impl] T-1 x")
  assert.equal(first.model, `${PROVIDER}/tier-mid`)
  const store = openStore(h.home, h.stateDir)
  assert.equal((await loadTask(store, "T-1"))?.routeProfile, "economy")
  await upsertTask(store, "T-1", { verify: "fail" })
  const next = await h.delegate("worker", "[impl] T-1 again")
  assert.equal(next.model, `${PROVIDER}/tier-mid`)
  assert.equal((await loadTask(store, "T-1"))?.routeProfile, "balanced")
})

test("a task that already has a routeProfile keeps that cursor after /profile", async () => {
  const h = await profileHost()
  await h.size({ task: "T-1", paths: h.small })
  await h.delegate("worker", "[impl] T-1 x")
  await h.runCommand("profile", "chief", "economy")
  const again = await h.delegate("worker", "[impl] T-1 still")
  assert.equal(again.model, `${PROVIDER}/tier-mid`)
  assert.equal((await loadTask(openStore(h.home, h.stateDir), "T-1"))?.routeProfile, "balanced")
})

test("the profile strong cap follows the last profileOrder name after a switch", async () => {
  const h = await profileHost({ maxStrongPerSession: 1 })
  await h.runCommand("profile", "chief", "economy")
  await h.size({ task: "T-1", paths: h.small })
  await h.size({ task: "T-2", paths: h.small })
  await h.delegate("worker", "[impl] T-1 x")
  await h.delegate("worker", "[impl] T-2 x")
  await h.runCommand("profile", "chief", "careful")
  await h.size({ task: "T-3", paths: h.small })
  await h.delegate("worker", "[impl] T-3 x")
  await h.size({ task: "T-4", paths: h.small })
  await assert.rejects(h.delegate("worker", "[impl] T-4 x"), /Profile limit of 1 reached/)
})

test("the soft budget still refuses implement after /profile", async () => {
  const h = await profileHost({ taskBudgetUsd: 1 })
  await h.runCommand("profile", "chief", "economy")
  await h.size({ task: "T-1", paths: h.small })
  await upsertTask(openStore(h.home, h.stateDir), "T-1", {
    spend: { cost: 1.5, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, sessions: {} },
  })
  await assert.rejects(h.delegate("worker", "[impl] T-1 x"), /budget/)
})

test("features.init false still registers /profile on a full host", async () => {
  const h = await fullHost({ status: false, init: false })
  assert.deepEqual(Object.keys(h.commands), ["profile"])
})
