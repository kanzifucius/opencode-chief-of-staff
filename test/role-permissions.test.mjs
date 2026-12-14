import assert from "node:assert/strict"
import { test } from "node:test"
import { agentSpecs } from "../src/agents/prompts.ts"
import { resolveConfig } from "../src/config/resolve.ts"
import { rolePermissions } from "../src/agents/permissions.ts"

const cfg = resolveConfig({})

function detection(overrides = {}) {
  return {
    status: "found",
    reason: "Found node.",
    ecosystems: ["node"],
    markers: ["package.json"],
    commands: { build: ["npm run build"], test: ["npm test"], lint: ["npm run lint"] },
    install: ["npm ci"],
    unclassified: [],
    unclassifiedCommands: [],
    skippedClones: [],
    capped: false,
    elapsedMs: 1,
    ...overrides,
  }
}

function has(rules, action, resource, effect) {
  return rules.some((rule) => rule.action === action && rule.resource === resource && rule.effect === effect)
}

test("scout and reviewer deny edit, and the worker does not", () => {
  const roles = rolePermissions(detection(), cfg)
  assert.equal(has(roles.scout, "edit", "*", "deny"), true)
  assert.equal(has(roles.reviewer, "edit", "*", "deny"), true)
  assert.equal(has(roles.worker, "edit", "*", "deny"), false)
  assert.equal(has(roles["pr-creator"], "edit", "*", "deny"), true)
})

test("worker allows each detected command and denies an unpublished command", () => {
  const roles = rolePermissions(detection(), cfg)
  assert.equal(has(roles.worker, "shell", "npm test *", "allow"), true)
  assert.equal(has(roles.worker, "shell", "npm run build *", "allow"), true)
  assert.equal(has(roles.worker, "shell", "npm run lint *", "allow"), true)
  assert.equal(has(roles.worker, "shell", "npm publish *", "allow"), false)
  assert.equal(has(roles.worker, "shell", "*", "deny"), true)
})

test("reviewer allows detected test and lint commands and not build", () => {
  const roles = rolePermissions(detection(), cfg)
  assert.equal(has(roles.reviewer, "shell", "npm test *", "allow"), true)
  assert.equal(has(roles.reviewer, "shell", "npm run lint *", "allow"), true)
  assert.equal(has(roles.reviewer, "shell", "npm run build *", "allow"), false)
})

test("strict default omits project command allows and still allows worker commit", () => {
  const roles = rolePermissions(detection({ status: "strict", commands: { build: [], test: [], lint: [] } }), cfg)
  assert.equal(has(roles.worker, "shell", "npm test *", "allow"), false)
  assert.equal(has(roles.worker, "shell", "git commit *", "allow"), true)
  assert.equal(has(roles.reviewer, "shell", "npm test *", "allow"), false)
})

test("chief keeps the state, wiki and subagent rules from today's agent list", () => {
  const roles = rolePermissions(detection(), cfg)
  const today = agentSpecs(cfg).find((spec) => spec.id === "chief").permissions
  for (const rule of today) {
    if (rule.action === "shell" && rule.resource.startsWith("git push")) continue
    assert.equal(
      roles.chief.some((item) => item.action === rule.action && item.resource === rule.resource && item.effect === rule.effect),
      true,
      `${rule.effect} ${rule.action} ${rule.resource}`,
    )
  }
})

test("an unclassified command asks, and a classified command left off the allow list stays denied", () => {
  const roles = rolePermissions(detection({ unclassified: ["scripts.test: a && b"], unclassifiedCommands: ["npm test"] }), cfg)
  assert.equal(has(roles.worker, "shell", "npm test *", "ask"), true)
  assert.equal(has(roles.worker, "shell", "npm publish *", "ask"), false)
})

test("pr-creator may push, and force or default-branch pushes stay denied", () => {
  const roles = rolePermissions(detection(), cfg)
  const rules = roles["pr-creator"]
  assert.equal(has(rules, "shell", "git push *", "allow"), true)
  assert.equal(has(rules, "shell", "gh pr create *", "allow"), false)
  assert.equal(has(rules, "shell", "gh pr view *", "allow"), false)
  assert.equal(has(rules, "shell", "git push --force *", "deny"), true)
  assert.equal(has(rules, "shell", "git push origin main", "deny"), true)
  assert.equal(has(rules, "shell", "git push origin master", "deny"), true)
  assert.equal(has(rules, "edit", `${cfg.stateDir || ".chief"}/**`, "allow") || rules.some((rule) => rule.action === "edit" && rule.effect === "allow" && rule.resource.endsWith("/**")), true)
  const pushAllow = rules.findIndex((rule) => rule.resource === "git push *" && rule.effect === "allow")
  const forceDeny = rules.findIndex((rule) => rule.resource === "git push --force *" && rule.effect === "deny")
  const mainDeny = rules.findIndex((rule) => rule.resource === "git push origin main" && rule.effect === "deny")
  assert.ok(pushAllow >= 0 && forceDeny > pushAllow && mainDeny > pushAllow)
})

test("registered agent specs stay on today's rules until the runtime change", () => {
  const worker = agentSpecs(cfg).find((spec) => spec.id === "worker")
  assert.equal(worker.permissions.some((rule) => rule.resource === "npm test *"), false)
  const creator = agentSpecs(cfg).find((spec) => spec.id === "pr-creator")
  assert.equal(creator.permissions.some((rule) => rule.resource === "gh pr create *"), false)
})
