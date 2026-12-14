import assert from "node:assert/strict"
import { test } from "node:test"
import { agentSpecs } from "../src/agents/prompts.ts"
import { parseDelegate, resolveConfig } from "../src/config/resolve.ts"
import { fullHost, routingHost } from "./harness.mjs"

const PROVIDER = "github-copilot"

test("prCreator defaults map [pr] to pr-creator on mid with worktree", () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.prCreator, true)
  const mapped = parseDelegate(cfg.delegate).get("pr")
  assert.deepEqual(mapped, { agent: "pr-creator", work: true, tier: "mid" })
  const specs = agentSpecs(cfg)
  assert.ok(specs.some((spec) => spec.id === "pr-creator"))
  const creator = specs.find((spec) => spec.id === "pr-creator")
  assert.match(creator.prompt, /task_pr/)
  assert.match(creator.prompt, /## Summary/)
  assert.match(creator.prompt, /Merge Danger/)
  assert.ok(creator.permissions.some((rule) => rule.action === "shell" && rule.resource === "git push *" && rule.effect === "deny"))
})

test("user delegate.pr wins over the default pr-creator map", () => {
  const cfg = resolveConfig({ delegate: { "[pr]": { agent: "my-pr", work: true, tier: "strong" } } })
  assert.deepEqual(parseDelegate(cfg.delegate).get("pr"), { agent: "my-pr", work: true, tier: "strong" })
})

test("prCreator false omits the agent and the default map entry", () => {
  const cfg = resolveConfig({ prCreator: false })
  assert.equal(parseDelegate(cfg.delegate).has("pr"), false)
  assert.ok(!agentSpecs(cfg).some((spec) => spec.id === "pr-creator"))
  assert.doesNotMatch(agentSpecs(cfg).find((spec) => spec.id === "chief").prompt, /\[pr\]/)
})

test("chief prompt and routing send [pr] to pr-creator", async () => {
  const h = await fullHost()
  assert.match(h.agents.chief.system, /\[pr\]/)
  assert.match(h.agents.chief.system, /task_pr/)
  assert.ok(h.agents["pr-creator"])
  assert.match(h.agents["pr-creator"].system, /Never run `git push`/)

  const routed = await routingHost({
    listedAgents: ["pr-creator", "worker", "scout", "reviewer", "chief"],
  })
  const sent = await routed.delegate("worker", "[pr] T-9 open the pull request")
  assert.equal(sent.agent, "pr-creator")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(sent.description, /pr-creator \(mapped\)/)
})
