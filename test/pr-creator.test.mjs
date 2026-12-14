import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { agentSpecs } from "../src/agents/prompts.ts"
import { parseDelegate, resolveConfig } from "../src/config/resolve.ts"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost, git, routingHost } from "./harness.mjs"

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
  assert.doesNotMatch(creator.prompt, /gh pr create/)
  assert.doesNotMatch(creator.prompt, /Prefer draft/)
  assert.match(creator.prompt, /ready-for-review/)
  assert.match(creator.prompt, /which pull request command can see this remote/)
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

test("pr-creator can call task_pr and task_verify as direct tools", async () => {
  const h = await fullHost()
  assert.equal(h.tools.task_pr?.options?.codemode, false)
  assert.equal(h.tools.task_verify?.options?.codemode, false)
  assert.ok(h.agents["pr-creator"])
  const { requiredToolWarnings } = await import("../src/index.ts")
  assert.deepEqual(
    requiredToolWarnings(resolveConfig({}), h.tools),
    [],
  )
})

test("a worktree instance registers task_pr so pr-creator can call it after the move", async () => {
  const h = await fullHost({ "pr.push": "allow" })
  await h.brief("T-8")
  await h.worktree({ task: "T-8", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-8")
  const there = await h.boot(tree)
  assert.ok(there.tools.task_pr, "pr-creator starts in the worktree, which loads its own plugin instance")
  assert.equal(there.tools.task_pr.options?.codemode, false)
  assert.equal(there.tools.task_verify?.options?.codemode, false)
  const { requiredToolWarnings } = await import("../src/index.ts")
  assert.deepEqual(requiredToolWarnings(resolveConfig({}), there.tools), [])
  await writeFile(path.join(tree, "pr.txt"), "ready\n")
  git(tree, "add", "pr.txt")
  git(tree, "commit", "-q", "-m", "ready for pr")
  await upsertTask(openStore(h.home, h.stateDir), "T-8", { status: "done", review: "finished", findings: "none", verify: "pass" })
  const out = await there.tools.task_pr.execute({ task: "T-8", dryRun: true })
  assert.match(out.content, /PR \(dry-run\): T-8/)
})

test("startup warns once when a mapped agent's required tool stays in the Code Mode catalog", async () => {
  const { requiredToolWarnings } = await import("../src/index.ts")
  const warnings = requiredToolWarnings(resolveConfig({}), {
    task_pr: { name: "task_pr" },
    task_verify: { name: "task_verify", options: { codemode: false } },
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /pr-creator/)
  assert.match(warnings[0], /task_pr/)
})

test("chief prompt and routing send [pr] to pr-creator", async () => {
  const h = await fullHost()
  assert.match(h.agents.chief.system, /\[pr\]/)
  assert.match(h.agents.chief.system, /task_pr/)
  assert.match(h.agents.chief.system, /leave the task open until the branch is merged/)
  assert.match(h.agents.chief.system, /After `task_pr` opens a PR, the task stays open until the branch is merged/)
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
