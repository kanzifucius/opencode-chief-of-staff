import assert from "node:assert/strict"
import { test } from "node:test"
import {
  flattenOptions,
  parseDelegate,
  resetConfigDeprecationWarnings,
  resolveConfig,
} from "../src/config/resolve.ts"

test("features.frontier defaults on, explicit false wins, and has no flat alias", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  assert.equal(resolveConfig({}, { warn: (message) => warnings.push(message) }).frontier, true)
  assert.equal(resolveConfig({ features: { frontier: false } }, { warn: (message) => warnings.push(message) }).frontier, false)
  const grouped = resolveConfig({ features: { frontier: true } }, { warn: (message) => warnings.push(message) })
  assert.equal(grouped.frontier, true)
  assert.equal(warnings.length, 0)
  const flat = resolveConfig({ frontier: false }, { warn: (message) => warnings.push(message) })
  assert.equal(flat.frontier, true)
})

test("grouped options flatten into the internal Config fields", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const cfg = resolveConfig(
    {
      features: { registerAgents: false, installDeps: true, continuationRetries: 4 },
      models: { maxStrongPerSession: 1, liveCapture: true, strictActual: "flag", strictTiers: "refuse" },
      agents: {
        prCreator: false,
        allow: ["docs"],
        discover: false,
        map: { docs: { agent: "docs", work: false } },
      },
      git: { push: "ask", statusBase: "develop", worktrees: "worktrunk", worktrunk: "/usr/local/bin/wt" },
      pr: { push: "allow", draft: false, closes: true },
      budget: { taskUsd: 1.5 },
      paths: { repos: ["repos", "../other"], wiki: "docs/wiki", areas: "domains" },
      sizing: { lightMaxTokens: 1000 },
      complexity: { highMinDirs: 9 },
      verify: { timeoutMs: 5_000 },
      close: { wikiLine: false },
      context: { replyLines: 3, mapMaxLines: 50 },
      sidebar: { enabled: false, sessionOnly: false, sections: ["brief", "tasks"] },
    },
    { warn: (message) => warnings.push(message) },
  )
  assert.equal(warnings.length, 0)
  assert.equal(cfg.agents, false)
  assert.equal(cfg.installDeps, true)
  assert.equal(cfg.continuationRetries, 4)
  assert.equal(cfg.maxStrongPerSession, 1)
  assert.equal(cfg.liveCapture, true)
  assert.equal(cfg.strictActual, "flag")
  assert.equal(cfg.strictTiers, "refuse")
  assert.equal(cfg.prCreator, false)
  assert.deepEqual(cfg.allowAgents, ["docs"])
  assert.equal(cfg.discoverAgents, false)
  assert.deepEqual(parseDelegate(cfg.delegate).get("docs"), { agent: "docs", work: false })
  assert.equal(cfg.push, "ask")
  assert.equal(cfg.statusBase, "develop")
  assert.equal(cfg.worktreeBackend, "worktrunk")
  assert.equal(cfg.worktrunkCommand, "/usr/local/bin/wt")
  assert.equal(cfg.prPush, "allow")
  assert.equal(cfg.prDraft, false)
  assert.equal(cfg.prCloses, true)
  assert.equal(cfg.taskBudgetUsd, 1.5)
  assert.deepEqual(cfg.subRepoRoot, ["repos", "../other"])
  assert.equal(cfg.wikiPath, "docs/wiki")
  assert.equal(cfg.areaRoot, "domains")
  assert.equal(cfg.lightMaxTokens, 1000)
  assert.equal(cfg.highMinDirs, 9)
  assert.equal(cfg.verifyTimeoutMs, 5_000)
  assert.equal(cfg.closeWikiLine, false)
  assert.equal(cfg.replyLines, 3)
  assert.equal(cfg.mapMaxLines, 50)
  assert.equal(cfg.sidebar, false)
  assert.equal(cfg.sidebarSessionOnly, false)
  assert.deepEqual(cfg.sidebarSections, ["brief", "tasks"])
})

test("flat aliases still work and warn once per key", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  const first = resolveConfig({ push: "allow", taskBudgetUsd: 2, delegate: { "[x]": "bot" } }, { warn })
  assert.equal(first.push, "allow")
  assert.equal(first.taskBudgetUsd, 2)
  assert.ok(parseDelegate(first.delegate).has("x"))
  assert.equal(warnings.length, 3)
  assert.match(warnings[0], /"push".*git\.push/)
  assert.match(warnings.join("\n"), /taskBudgetUsd.*budget\.taskUsd/)
  assert.match(warnings.join("\n"), /delegate.*agents\.map/)

  const before = warnings.length
  resolveConfig({ push: "ask", taskBudgetUsd: 3 }, { warn })
  assert.equal(warnings.length, before)
})

test("grouped options win over flat aliases and warn that the flat key was ignored", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const cfg = resolveConfig(
    {
      push: "allow",
      git: { push: "deny" },
      prPush: "deny",
      pr: { push: "ask" },
    },
    { warn: (message) => warnings.push(message) },
  )
  assert.equal(cfg.push, "deny")
  assert.equal(cfg.prPush, "ask")
  assert.match(warnings.join("\n"), /"push" was ignored/)
  assert.match(warnings.join("\n"), /"prPush" was ignored/)
})

test("pr.draft defaults off so a pull request is ready for review", () => {
  resetConfigDeprecationWarnings()
  assert.equal(resolveConfig({}).prDraft, false)
  assert.equal(resolveConfig({ pr: { draft: true } }).prDraft, true)
  assert.equal(resolveConfig({ prDraft: true }).prDraft, true)
})

test("features.seams defaults on, explicit false wins, and accepts the grouped name", () => {
  resetConfigDeprecationWarnings()
  assert.equal(resolveConfig({}).seams, true)
  assert.equal(resolveConfig({ features: { seams: false } }).seams, false)
  assert.equal(resolveConfig({ features: { seams: true } }).seams, true)
})

test("features.prototype defaults on, explicit false wins, and accepts the grouped name", () => {
  resetConfigDeprecationWarnings()
  assert.equal(resolveConfig({}).prototype, true)
  assert.equal(resolveConfig({ features: { prototype: false } }).prototype, false)
  assert.equal(resolveConfig({ features: { prototype: true } }).prototype, true)
})

test("features.bugLoop defaults on, explicit false wins, and accepts the grouped name", () => {
  resetConfigDeprecationWarnings()
  assert.equal(resolveConfig({}).bugLoop, true)
  assert.equal(resolveConfig({ features: { bugLoop: false } }).bugLoop, false)
  assert.equal(resolveConfig({ features: { bugLoop: true } }).bugLoop, true)
})

test("features.registerAgents maps to internal agents", () => {
  resetConfigDeprecationWarnings()
  const cfg = resolveConfig({ features: { registerAgents: false } })
  assert.equal(cfg.agents, false)
})

test("ambiguous top-level names: non-objects stay flat, objects are groups", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  assert.equal(resolveConfig({ agents: false }, { warn }).agents, false)
  assert.equal(resolveConfig({ sizing: false, complexity: false }, { warn }).sizing, false)
  assert.equal(resolveConfig({ sizing: false }, { warn }).complexity, true)
  assert.equal(resolveConfig({ sidebar: false }, { warn }).sidebar, false)
  assert.equal(resolveConfig({ sizing: { lightMaxTokens: 12 } }, { warn }).lightMaxTokens, 12)
  assert.equal(resolveConfig({ sizing: { lightMaxTokens: 12 } }, { warn }).sizing, true)
  assert.equal(
    resolveConfig({ agents: { allow: ["docs"] }, discoverAgents: false }, { warn }).allowAgents[0],
    "docs",
  )
})

test("profile settings stay grouped only and leftover routing is absent", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  const defaults = resolveConfig({}, { warn })
  assert.equal("routing" in defaults, false)
  assert.equal("tiers" in defaults, false)
  assert.equal("chiefSelfImpl" in defaults, false)
  assert.equal(defaults.profiles.balanced.chief, "github-copilot/tier-strong")
  const profiles = {
    economy: {
      chief: "github-copilot/tier-mid",
      scout: "github-copilot/tier-cheap",
      worker: "github-copilot/tier-mid",
      reviewer: "github-copilot/tier-strong",
    },
    balanced: {
      chief: "github-copilot/tier-strong",
      scout: "github-copilot/tier-cheap",
      worker: "github-copilot/tier-mid",
      reviewer: "github-copilot/tier-strong",
    },
    careful: {
      chief: "github-copilot/tier-strong",
      scout: "github-copilot/tier-mid",
      worker: "github-copilot/tier-strong",
      reviewer: "github-copilot/tier-strong",
    },
  }
  const cfg = resolveConfig(
    { models: { routing: "profile", profile: "economy", profileOrder: ["economy", "balanced", "careful"], profiles } },
    { warn },
  )
  assert.equal("routing" in cfg, false)
  assert.equal(cfg.profile, "economy")
  assert.deepEqual(cfg.profileOrder, ["economy", "balanced", "careful"])
  assert.equal(cfg.profiles.economy.worker, "github-copilot/tier-mid")
  assert.match(warnings.join("\n"), /models\.routing is leftover/)
  const flat = resolveConfig({ routing: "tiers" }, { warn })
  assert.equal("routing" in flat, false)
  const before = warnings.length
  const tiers = resolveConfig({ models: { routing: "tiers" } }, { warn })
  assert.equal("routing" in tiers, false)
  assert.equal(warnings.length, before)
})

test("leftover routing, tiers, chiefSelfImpl and map tier warn once and stay ignored", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  const cfg = resolveConfig(
    {
      models: { routing: "tiers", tiers: { cheap: ["github-copilot/tier-strong"] } },
      features: { chiefSelfImpl: true },
      agents: { map: { docs: { agent: "docs", work: false, tier: "cheap" } } },
    },
    { warn },
  )
  assert.equal("routing" in cfg, false)
  assert.equal("tiers" in cfg, false)
  assert.equal("chiefSelfImpl" in cfg, false)
  assert.deepEqual(parseDelegate(cfg.delegate).get("docs"), { agent: "docs", work: false })
  const leftover = warnings.filter((line) => /leftover/.test(line))
  assert.equal(leftover.length, 4)
  assert.match(leftover.join("\n"), /models\.routing is leftover/)
  assert.match(leftover.join("\n"), /models\.tiers is leftover/)
  assert.match(leftover.join("\n"), /features\.chiefSelfImpl is leftover/)
  assert.match(leftover.join("\n"), /agents\.map tier is leftover/)
  resolveConfig(
    {
      models: { routing: "profile", tiers: { mid: ["github-copilot/tier-cheap"] } },
      chiefSelfImpl: false,
      delegate: { docs: { agent: "docs", tier: "mid" } },
    },
    { warn },
  )
  assert.equal(warnings.filter((line) => /leftover/.test(line)).length, 4)
})

test("agents.prCreator seeds the default [pr] map unless map.pr is set", () => {
  resetConfigDeprecationWarnings()
  const on = resolveConfig({ agents: { prCreator: true } })
  assert.deepEqual(parseDelegate(on.delegate).get("pr"), {
    agent: "pr-creator",
    work: true,
  })
  const off = resolveConfig({
    agents: {
      prCreator: true,
      map: { pr: { agent: "my-pr", work: true, tier: "strong" } },
    },
  })
  assert.deepEqual(parseDelegate(off.delegate).get("pr"), {
    agent: "my-pr",
    work: true,
  })
})

test("flattenOptions is exported for unit checks", () => {
  resetConfigDeprecationWarnings()
  const flat = flattenOptions({ paths: { stateDir: "var/chief" }, stateDir: "ignored" }, () => {})
  assert.equal(flat.stateDir, "var/chief")
})

test("nullish grouped paths and feature flags fall back to defaults", () => {
  resetConfigDeprecationWarnings()
  const cfg = resolveConfig({
    paths: { areas: null, wiki: null, home: null, stateDir: null },
    features: { init: null, registerAgents: null },
  })
  assert.equal(cfg.areaRoot, "areas")
  assert.equal(cfg.wikiPath, "wiki")
  assert.equal(cfg.home, "")
  assert.equal(cfg.stateDir, "")
  assert.equal(cfg.init, true)
  assert.equal(cfg.agents, true)
})

test("explicit false feature flags still win after coercion", () => {
  resetConfigDeprecationWarnings()
  const cfg = resolveConfig({ features: { init: false, registerAgents: false } })
  assert.equal(cfg.init, false)
  assert.equal(cfg.agents, false)
})
