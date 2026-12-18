import assert from "node:assert/strict"
import { test } from "node:test"
import {
  flattenOptions,
  parseDelegate,
  resetConfigDeprecationWarnings,
  resolveConfig,
} from "../src/config/resolve.ts"

test("features.workflow is full by default, light turns the grill and spec gates off, and an unknown value is full", () => {
  const cfg = (features) => resolveConfig(features ? { features } : {})
  assert.deepEqual([cfg().workflow, cfg().grill, cfg().spec], ["full", true, true])
  assert.deepEqual([cfg({ workflow: "light" }).workflow, cfg({ workflow: "light" }).grill, cfg({ workflow: "light" }).spec], ["light", false, false])
  assert.equal(cfg({ workflow: "nope" }).workflow, "full")
  assert.equal(cfg({ workflow: null }).workflow, "full")
  const removed = resolveConfig({ features: { grill: false, spec: false, frontier: false } })
  assert.equal(removed.workflow, "full")
})

test("grouped options flatten into the internal Config fields", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const cfg = resolveConfig(
    {
      features: { installDeps: true, continuationRetries: 4 },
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
      paths: { worktrees: "wt", worktree: "{task}", wiki: "docs/wiki", areas: "domains" },
      verify: { timeoutMs: 5_000 },
      close: { retro: false },
      context: { replyLines: 3, mapMaxLines: 50 },
      sidebar: { enabled: false, sessionOnly: false, sections: ["doc", "tasks"] },
    },
    { warn: (message) => warnings.push(message) },
  )
  assert.equal(warnings.length, 0)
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
  assert.equal(cfg.worktreeRoot, "wt")
  assert.equal(cfg.worktreePath, "{task}")
  assert.equal(cfg.wikiPath, "docs/wiki")
  assert.equal(cfg.areaRoot, "domains")
  assert.equal(cfg.verifyTimeoutMs, 5_000)
  assert.equal(cfg.closeRetro, false)
  assert.equal(cfg.replyLines, 3)
  assert.equal(cfg.mapMaxLines, 50)
  assert.equal(cfg.sidebar, false)
  assert.equal(cfg.sidebarSessionOnly, false)
  assert.deepEqual(cfg.sidebarSections, ["doc", "tasks"])
})

test("flat aliases are ignored and warn once per key", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  const first = resolveConfig({ push: "allow", taskBudgetUsd: 2, delegate: { "[x]": "bot" }, denyPush: false }, { warn })
  assert.equal(first.push, "deny")
  assert.equal(first.taskBudgetUsd, 0)
  assert.equal(parseDelegate(first.delegate).has("x"), false)
  assert.equal(warnings.length, 4)
  assert.match(warnings.join("\n"), /"push".*git\.push/)
  assert.match(warnings.join("\n"), /taskBudgetUsd.*budget\.taskUsd/)
  assert.match(warnings.join("\n"), /delegate.*agents\.map/)
  assert.match(warnings.join("\n"), /denyPush/)

  const before = warnings.length
  resolveConfig({ push: "ask", taskBudgetUsd: 3 }, { warn })
  assert.equal(warnings.length, before)
})

test("pr.draft defaults off so a pull request is ready for review", () => {
  resetConfigDeprecationWarnings()
  assert.equal(resolveConfig({}).prDraft, false)
  assert.equal(resolveConfig({ pr: { draft: true } }).prDraft, true)
  assert.equal(resolveConfig({ prDraft: true }, { warn: () => {} }).prDraft, false)
})

test("a top-level name that is also a group: objects are groups, other values are ignored", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  assert.equal(resolveConfig({ sidebar: false }, { warn }).sidebar, true)
  const cfg = resolveConfig({ agents: { allow: ["docs"] }, discoverAgents: false }, { warn })
  assert.equal(cfg.allowAgents[0], "docs")
  assert.equal(cfg.discoverAgents, true)
})

test("profile settings are read from the models group", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const warn = (message) => warnings.push(message)
  const defaults = resolveConfig({}, { warn })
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
    { models: { profile: "economy", profileOrder: ["economy", "balanced", "careful"], profiles } },
    { warn },
  )
  assert.equal(cfg.profile, "economy")
  assert.deepEqual(cfg.profileOrder, ["economy", "balanced", "careful"])
  assert.equal(cfg.profiles.economy.worker, "github-copilot/tier-mid")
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
      map: { pr: { agent: "my-pr", work: true } },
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
    paths: { areas: null, wiki: null, home: null, stateDir: null, worktrees: null, worktree: null },
  })
  assert.equal(cfg.areaRoot, "areas")
  assert.equal(cfg.wikiPath, "wiki")
  assert.equal(cfg.home, "")
  assert.equal(cfg.stateDir, "")
  assert.equal(cfg.worktreeRoot, "worktrees")
  assert.equal(cfg.worktreePath, "{repo}/{task}")
})

test("paths.repos and features.areas are no longer read and do not warn", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const cfg = resolveConfig({ paths: { repos: ["other"] }, features: { areas: false } }, { warn: (m) => warnings.push(m) })
  assert.equal(cfg.worktreeRoot, "worktrees")
  assert.equal(cfg.areas, undefined)
  assert.deepEqual(warnings, [])
})
