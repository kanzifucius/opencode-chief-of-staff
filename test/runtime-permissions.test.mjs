import assert from "node:assert/strict"
import { test } from "node:test"
import { agentSpecs } from "../src/agents/prompts.ts"
import { resolveConfig } from "../src/config/resolve.ts"

const warnings = []
const warn = (message) => warnings.push(message)

test("no permissions block keeps today's registered rules", () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.permissions, undefined)
  const worker = agentSpecs(cfg).find((spec) => spec.id === "worker")
  assert.deepEqual(worker.permissions, [
    { action: "question", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "allow" },
    { action: "shell", resource: "git push *", effect: "deny" },
  ])
})

test("an accepted permissions block replaces the role lists and still denies push", () => {
  const cfg = resolveConfig({
    permissions: {
      source: "detected",
      ecosystems: ["node"],
      commands: { build: [], test: ["npm test"], lint: [] },
      roles: {
        worker: [
          { action: "shell", resource: "*", effect: "deny" },
          { action: "shell", resource: "npm test *", effect: "allow" },
        ],
        "pr-creator": [
          { action: "edit", resource: "*", effect: "deny" },
          { action: "shell", resource: "gh pr create *", effect: "allow" },
        ],
      },
    },
  })
  assert.equal(cfg.permissions.source, "detected")
  const worker = agentSpecs(cfg).find((spec) => spec.id === "worker")
  assert.equal(worker.permissions.some((rule) => rule.resource === "npm test *" && rule.effect === "allow"), true)
  assert.equal(worker.permissions.some((rule) => rule.resource === "git push *" && rule.effect === "deny"), true)
  const creator = agentSpecs(cfg).find((spec) => spec.id === "pr-creator")
  assert.equal(creator.permissions.some((rule) => rule.resource === "gh pr create *"), true)
})

test("a bad permissions source leaves today's rules in place", () => {
  warnings.length = 0
  const cfg = resolveConfig({ permissions: { source: "manual", roles: { worker: [] } } }, { warn })
  assert.equal(cfg.permissions, undefined)
  assert.match(warnings.join("\n"), /permissions\.source/)
  const worker = agentSpecs(cfg).find((spec) => spec.id === "worker")
  assert.deepEqual(worker.permissions, [
    { action: "question", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "allow" },
    { action: "shell", resource: "git push *", effect: "deny" },
  ])
})
