// Opt-in profile routing: one scout, worker and reviewer model from a named profile.
import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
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

const known = { cause_known: true, design_choice: false }

async function profileHost(options = {}) {
  return host({ tasks: true, chiefSelfImpl: false, models: profileModels, ...options })
}

async function ready(h, task, paths) {
  await h.size({ task, paths })
}

test("default routing is profile and a config with no models block uses the built-in worker", async () => {
  const cfg = resolveConfig({})
  assert.equal("routing" in cfg, false)
  assert.equal("tiers" in cfg, false)
  assert.equal("chiefSelfImpl" in cfg, false)
  assert.equal(cfg.profile, "balanced")
  assert.equal(cfg.profiles.balanced.worker, `${PROVIDER}/tier-mid`)
  assert.equal(cfg.profiles.balanced.chief, `${PROVIDER}/tier-strong`)
  const h = await host({ chiefSelfImpl: false })
  await h.size({ task: "T-1", paths: h.small })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(sent.description, /^\[impl\] T-1/)
})

test("a leftover models.routing of tiers warns and still uses the profile worker", async () => {
  const { resetConfigDeprecationWarnings } = await import("../src/config/resolve.ts")
  resetConfigDeprecationWarnings()
  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    const h = await host({ chiefSelfImpl: false, models: { routing: "tiers" } })
    assert.match(heard.join("\n"), /models\.routing is leftover and is ignored/)
    await h.size({ task: "T-1", paths: h.small })
    await h.rate({ task: "T-1", files: [h.invoice], ...known })
    await h.stakes({ task: "T-1", stakes: "low" })
    const sent = await h.delegate("worker", "[impl/low] T-1 x")
    assert.equal(sent.model, `${PROVIDER}/tier-mid`)
    assert.match(sent.description, /^\[impl\] T-1/)
  } finally {
    console.warn = original
  }
})

test("a leftover models.tiers warns and does not choose the model", async () => {
  const { resetConfigDeprecationWarnings } = await import("../src/config/resolve.ts")
  resetConfigDeprecationWarnings()
  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    const leftover = { models: { tiers: { cheap: [`${PROVIDER}/tier-strong`] } } }
    const resolved = resolveConfig(leftover)
    assert.equal("tiers" in resolved, false)
    const h = await host(leftover)
    assert.match(heard.join("\n"), /models\.tiers is leftover and is ignored/)
    await h.size({ task: "T-1", paths: h.small })
    const sent = await h.delegate("worker", "[impl] T-1 x")
    assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  } finally {
    console.warn = original
  }
})

test("default profile routing refuses setup when a tier alias is missing", async () => {
  await assert.rejects(
    host({}, ["tier-cheap", "tier-mid"]),
    /models\.strictTiers is refuse.*profile models are not live/,
  )
})

test("default profile chief mismatch warns on a read-only lookup and still names the session model", async () => {
  const h = await host()
  h.world.sessionModels.chief = { providerID: PROVIDER, id: "tier-cheap" }
  const heard = []
  const original = console.warn
  console.warn = (...args) => {
    heard.push(args.map(String).join(" "))
  }
  try {
    const sent = await h.delegate("scout", "[lookup] T-1 x")
    assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
    assert.match(heard.join("\n"), /Chief model mismatch.*tier-strong.*run \/profile/)
    assert.doesNotMatch(heard.join("\n"), /models\.routing to "tiers"/)
    await h.size({ task: "T-1", paths: h.small })
    await assert.rejects(
      h.delegate("worker", "[impl] T-1 x"),
      /Chief model mismatch.*tier-strong.*run \/profile/,
    )
  } finally {
    console.warn = original
  }
})

test("profile routing refuses setup when a role model is missing", async () => {
  const missing = {
    ...profiles,
    balanced: { ...profiles.balanced, worker: `${PROVIDER}/missing-worker` },
  }
  await assert.rejects(
    host({ models: { ...profileModels, profiles: missing } }),
    /models\.strictTiers is refuse/,
  )
})

test("scout labels use the profile scout model and size still gates gather", async () => {
  const h = await profileHost()
  const lookup = await h.delegate("scout", "[lookup] T-1 find the file")
  assert.equal(lookup.model, `${PROVIDER}/tier-cheap`)
  await ready(h, "T-1", h.small)
  await assert.rejects(h.delegate("scout", "[gather] T-1"), /light/)
  await ready(h, "T-2", h.large)
  const gather = await h.delegate("scout", "[gather] T-2")
  assert.equal(gather.model, `${PROVIDER}/tier-cheap`)
  assert.match(gather.description, /^\[gather\] T-2/)
  await ready(h, "T-3", [...h.large, h.third])
  const deep = await h.delegate("scout", "[gather] T-3")
  assert.equal(deep.model, `${PROVIDER}/tier-cheap`)
  assert.match(deep.description, /^\[gather\/deep\] T-3/)
  const heavy = await h.delegate("worker", "[impl] T-2 x")
  assert.equal(heavy.model, `${PROVIDER}/tier-mid`)
})

test("implement labels use the profile worker and rewrite to impl", async () => {
  const h = await profileHost()
  await ready(h, "T-1", h.small)
  const low = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(low.model, `${PROVIDER}/tier-mid`)
  assert.match(low.description, /^\[impl\] T-1/)
  await ready(h, "T-2", h.small)
  await h.rate({ task: "T-2", files: [h.invoice], cause_known: false, design_choice: false })
  const high = await h.delegate("worker", "[impl/high] T-2 x")
  assert.equal(high.model, `${PROVIDER}/tier-mid`)
  assert.match(high.description, /^\[impl\] T-2/)
  const bare = await h.delegate("worker", "[impl] T-2 again")
  assert.equal(bare.model, `${PROVIDER}/tier-mid`)
})

test("a profile without prCreator still parses and [pr] uses the worker model", async () => {
  const cfg = resolveConfig({
    models: {
      routing: "profile",
      profile: "balanced",
      profileOrder: ["balanced"],
      profiles: {
        balanced: {
          chief: `${PROVIDER}/tier-strong`,
          scout: `${PROVIDER}/tier-cheap`,
          worker: `${PROVIDER}/tier-mid`,
          reviewer: `${PROVIDER}/tier-strong`,
        },
      },
    },
  })
  assert.equal(cfg.profiles.balanced.prCreator, undefined)
  assert.equal(cfg.profiles.balanced.worker, `${PROVIDER}/tier-mid`)
  const h = await host({
    models: {
      routing: "profile",
      profile: "balanced",
      profileOrder: ["balanced"],
      profiles: {
        balanced: {
          chief: `${PROVIDER}/tier-strong`,
          scout: `${PROVIDER}/tier-cheap`,
          worker: `${PROVIDER}/tier-wide`,
          reviewer: `${PROVIDER}/tier-strong`,
        },
      },
    },
    prCreator: true,
  })
  const sent = await h.delegate("pr-creator", "[pr] T-1 open the pull request")
  assert.equal(sent.agent, "pr-creator")
  assert.equal(sent.model, `${PROVIDER}/tier-wide`)
})

test("an explicit prCreator model is used for [pr]", async () => {
  const h = await profileHost({
    models: {
      ...profileModels,
      profiles: {
        ...profiles,
        balanced: { ...profiles.balanced, prCreator: `${PROVIDER}/tier-strong` },
      },
    },
  })
  const sent = await h.delegate("pr-creator", "[pr] T-1 open the pull request")
  assert.equal(sent.model, `${PROVIDER}/tier-strong`)
})

test("built-in profiles name prCreator", () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.profiles.balanced.prCreator, `${PROVIDER}/tier-mid`)
  assert.equal(cfg.profiles.careful.prCreator, `${PROVIDER}/tier-strong#high`)
})

test("review uses the profile reviewer model", async () => {
  const h = await profileHost()
  await ready(h, "T-1", h.small)
  const sent = await h.delegate("reviewer", "[review] T-1 check")
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`)
  assert.equal(sent.sessionID, undefined)
})

test("a mapped pin still wins and a missing pin refuses", async () => {
  const h = await profileHost({
    delegate: { lookup: { agent: "scout", model: `${PROVIDER}/tier-wide` } },
  })
  const sent = await h.delegate("scout", "[lookup] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-wide`)
  const bad = await profileHost({
    delegate: { lookup: { agent: "scout", model: `${PROVIDER}/no-such-model` } },
  })
  await assert.rejects(bad.delegate("scout", "[lookup] T-1 x"), /not in the model list/)
})

test("pass-through leaves the agent model unset", async () => {
  const h = await profileHost({ allowAgents: ["docs"], discoverAgents: false })
  const sent = await h.delegate("docs", "[agent/docs] T-1 x")
  assert.equal(sent.model, undefined)
})

test("a known chief model mismatch warns on read-only labels and still refuses implement", async () => {
  const h = await profileHost()
  h.world.sessionModels.chief = { providerID: PROVIDER, id: "tier-cheap" }
  const lookup = await h.delegate("scout", "[lookup] T-1 x")
  assert.equal(lookup.model, `${PROVIDER}/tier-cheap`)
  const size = await h.delegate("scout", "[size] T-1 what does it need")
  assert.equal(size.model, `${PROVIDER}/tier-cheap`)
  const mapped = await h.delegate("scout", "[map] app")
  assert.equal(mapped.model, `${PROVIDER}/tier-cheap`)
  const after = { tool: "subagent", id: "c1", status: "completed", result: { content: "ok", metadata: {} } }
  await h.at.hooks["execute.after"](after)
  assert.match(String(after.result.content), /Chief model mismatch/)
  await h.size({ task: "T-1", paths: h.small })
  await assert.rejects(h.delegate("worker", "[impl] T-1 x"), /Chief model mismatch/)
  const open = await profileHost()
  const sent = await open.delegate("scout", "[lookup] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-cheap`)
})

test("a failed verify moves the next implement and escalate to the next profile", async () => {
  const h = await profileHost()
  await ready(h, "T-1", h.small)
  const first = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(first.model, `${PROVIDER}/tier-mid`)
  const store = openStore(h.home, h.stateDir)
  assert.equal((await loadTask(store, "T-1"))?.routeProfile, "balanced")
  await upsertTask(store, "T-1", { verify: "fail" })
  const next = await h.delegate("worker", "[impl] T-1 again")
  assert.equal(next.model, `${PROVIDER}/tier-strong#high`)
  assert.equal((await loadTask(store, "T-1"))?.routeProfile, "careful")
  const again = await h.delegate("worker", "[impl] T-1 still careful")
  assert.equal(again.model, `${PROVIDER}/tier-strong#high`)
  await upsertTask(store, "T-1", { verify: "fail", profileAdvanced: false })
  const follow = await h.delegate("worker", "keep going", { child: "child-keep" })
  assert.equal(follow.model, undefined)
  await assert.rejects(h.delegate("worker", "[escalate] T-1", { child: "child-keep" }), /Ask the user/)
})

test("/profile off the recorded route clears the verify-failed last-profile gate", async () => {
  const h = await profileHost()
  await ready(h, "T-1", h.small)
  await h.delegate("worker", "[impl] T-1 x")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { verify: "fail", routeProfile: "careful", profileAdvanced: false })
  await assert.rejects(h.delegate("worker", "[impl] T-1 stuck"), /Ask the user/)
  assert.match((await h.runCommand("profile", "chief", "economy")).text, /Switched this session to profile "economy"/)
  const sent = await h.delegate("worker", "[impl] T-1 after profile")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.equal((await loadTask(store, "T-1"))?.routeProfile, "economy")
  assert.equal((await loadTask(store, "T-1"))?.profileAdvanced, true)
})

test("escalate after a fail uses the next profile worker", async () => {
  const h = await profileHost()
  await ready(h, "T-1", h.small)
  await h.delegate("worker", "[impl] T-1 x")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { verify: "fail" })
  const sent = await h.delegate("worker", "[escalate] T-1", { child: "child-1" })
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`)
})

test("profile close requires review and a passing verify", async () => {
  const h = await fullHost({ models: profileModels, chiefSelfImpl: false })
  await h.open({ task: "T-1", title: "Close me", doneWhen: "`npm test`", ac: "works" })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done" })
  await assert.rejects(h.close({ task: "T-1" }), /review/)
  await upsertTask(store, "T-1", { review: "finished" })
  await assert.rejects(h.close({ task: "T-1" }), /verify|Done when/)
  await upsertTask(store, "T-1", { verify: "fail" })
  await assert.rejects(h.close({ task: "T-1" }), /verify|Done when/)
})

test("profile budget refuses implement after the limit", async () => {
  const h = await profileHost({ taskBudgetUsd: 1 })
  await ready(h, "T-1", h.small)
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", {
    spend: { cost: 1.5, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, sessions: {} },
  })
  await assert.rejects(h.delegate("worker", "[impl] T-1 x"), /budget/)
  const allowed = await h.delegate("worker", "[impl] T-1 budget-ok")
  assert.equal(allowed.model, `${PROVIDER}/tier-mid`)
})

test("chief self-impl does not refuse a low rating in profile mode", async () => {
  const h = await profileHost({ chiefSelfImpl: true })
  await h.size({ task: "T-1", paths: h.small })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "low" })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
})

test("profile routing tells the chief to send [impl] for a low low-stakes task", async () => {
  const h = await fullHost({ chiefSelfImpl: true, discoverAgents: false })
  assert.match(h.agents.chief.description, /May edit the home repo/)
  assert.doesNotMatch(h.agents.chief.description, /Implements simple/)
  assert.equal(
    h.agents.chief.permissions.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "allow"),
    true,
  )
  assert.match(h.agents.chief.system, /Favour sub-agents/i)
  assert.match(h.agents.chief.system, /full rights to edit the home repo/i)
  assert.doesNotMatch(h.agents.chief.system, /skip the worker and implement/)
  await h.size({ task: "T-1", paths: [h.invoice] })
  const rated = await h.rate({ task: "T-1", files: [h.invoice], ...known })
  assert.match(rated, /Next: call task_stakes for T-1/)
  assert.doesNotMatch(rated, /implement yourself/i)
  const stakes = await h.stakes({ task: "T-1", stakes: "low" })
  assert.match(stakes, /worker "\[impl\] T-1"/)
  assert.doesNotMatch(stakes, /implement yourself/i)
  assert.doesNotMatch(stakes, /do not send a worker/i)
})
