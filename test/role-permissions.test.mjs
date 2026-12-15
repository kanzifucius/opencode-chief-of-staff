import assert from "node:assert/strict"
import { test } from "node:test"
import { agentSpecs } from "../src/agents/prompts.ts"
import { resolveConfig } from "../src/config/resolve.ts"
import { STANDING_TOOLS, rolePermissions } from "../src/agents/permissions.ts"
import { lastMatch } from "../src/init/permissions-write.ts"

const cfg = resolveConfig({})

function has(rules, action, resource, effect) {
  return rules.some((rule) => rule.action === action && rule.resource === resource && rule.effect === effect)
}

test("scout and reviewer deny edit, and the worker does not", () => {
  const roles = rolePermissions(cfg)
  assert.equal(has(roles.scout, "edit", "*", "deny"), true)
  assert.equal(has(roles.reviewer, "edit", "*", "deny"), true)
  assert.equal(has(roles.worker, "edit", "*", "deny"), false)
  assert.equal(has(roles["pr-creator"], "edit", "*", "deny"), true)
})

test("worker matches OpenCode build; reviewer keeps the standing tools", () => {
  const roles = rolePermissions(cfg)
  assert.ok(STANDING_TOOLS.includes("npm *"))
  assert.ok(STANDING_TOOLS.includes("pytest *"))
  assert.ok(STANDING_TOOLS.includes("./gradlew *"))
  assert.equal(has(roles.worker, "shell", "*", "allow"), true)
  assert.equal(has(roles.worker, "question", "*", "allow"), true)
  assert.equal(has(roles.worker, "external_directory", "*", "allow"), true)
  assert.equal(has(roles.worker, "external_directory", "*", "deny"), false)
  for (const tool of STANDING_TOOLS) {
    assert.equal(has(roles.reviewer, "shell", tool, "allow"), true, tool)
  }
  assert.equal(has(roles.reviewer, "shell", "*", "deny"), true)
  assert.equal(has(roles.scout, "shell", "npm *", "allow"), false)
  const host = [{ action: "*", resource: "*", effect: "allow" }]
  assert.equal(lastMatch([...host, ...roles.worker], "external_directory", "/tmp/other"), "allow")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "npm test"), "allow")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "npm publish"), "allow")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "pytest tests"), "allow")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "curl https://example.test"), "allow")
  assert.equal(lastMatch([...host, ...roles.reviewer], "shell", "cargo test"), "allow")
  assert.equal(lastMatch([...host, ...roles.reviewer], "shell", "curl https://example.test"), "deny")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "rm -rf build"), "deny")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "sudo npm test"), "deny")
  assert.equal(lastMatch([...host, ...roles.worker], "shell", "git push origin feat/x"), "deny")
})

test("strict default omits standing tools and still allows worker commit", () => {
  const roles = rolePermissions(cfg, { strict: true })
  assert.equal(has(roles.worker, "shell", "*", "allow"), false)
  assert.equal(has(roles.worker, "shell", "npm *", "allow"), false)
  assert.equal(has(roles.worker, "shell", "git commit *", "allow"), true)
  assert.equal(has(roles.reviewer, "shell", "npm *", "allow"), false)
})

test("chief allows the question action so the questions tool is not asked for permission", () => {
  const roles = rolePermissions(cfg)
  const today = agentSpecs(cfg).find((spec) => spec.id === "chief").permissions
  assert.equal(has(roles.chief, "question", "*", "allow"), true)
  assert.equal(has(today, "question", "*", "allow"), true)
  assert.equal(lastMatch(roles.chief, "question", "*"), "allow")
  assert.equal(lastMatch(today, "question", "*"), "allow")
})

test("chief has full home-repo edit, broad shell and external_directory", () => {
  const roles = rolePermissions(cfg)
  const host = [{ action: "*", resource: "*", effect: "allow" }]
  assert.equal(has(roles.chief, "edit", "*", "allow"), true)
  assert.equal(has(roles.chief, "edit", "*", "deny"), false)
  assert.equal(has(roles.chief, "shell", "*", "allow"), true)
  assert.equal(has(roles.chief, "external_directory", "*", "allow"), true)
  assert.equal(has(roles.chief, "external_directory", "*", "deny"), false)
  assert.equal(lastMatch([...host, ...roles.chief], "edit", "src/index.ts"), "allow")
  assert.equal(lastMatch([...host, ...roles.chief], "shell", "npm test"), "allow")
  assert.equal(lastMatch([...host, ...roles.chief], "shell", "curl https://example.test"), "allow")
  assert.equal(lastMatch([...host, ...roles.chief], "external_directory", "/tmp/other"), "allow")
  assert.equal(lastMatch([...host, ...roles.chief], "shell", "rm -rf build"), "deny")
  assert.equal(lastMatch([...host, ...roles.chief], "shell", "sudo npm test"), "deny")
  assert.equal(lastMatch([...host, ...roles.chief], "shell", "git push origin feat/x"), "deny")
})

test("chief proposal keeps the subagent and broad-edit rules from today's agent list", () => {
  const roles = rolePermissions(cfg)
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

test("pr-creator may push, and force or default-branch pushes stay denied", () => {
  const roles = rolePermissions(cfg)
  const rules = roles["pr-creator"]
  assert.equal(has(rules, "shell", "git push *", "allow"), true)
  assert.equal(has(rules, "shell", "npm *", "allow"), false)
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
  assert.equal(worker.permissions.some((rule) => rule.resource === "npm *"), false)
  assert.equal(has(worker.permissions, "question", "*", "allow"), true)
  const creator = agentSpecs(cfg).find((spec) => spec.id === "pr-creator")
  assert.equal(creator.permissions.some((rule) => rule.resource === "gh pr create *"), false)
})
