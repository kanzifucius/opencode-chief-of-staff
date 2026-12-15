// The chief of staff parts: agents, briefs, worktrees, the session move and the guards.
// Driven by a stub host on real git repositories: no OpenCode server and no model.
import assert from "node:assert/strict"
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { taskRows } from "../src/tui/board.ts"
import {
  allowQuestion,
  allowReviewerReport,
  applyWorktreeLock,
  escalateHighStakes,
  installHighStakesHook,
  installQuestionHook,
  worktreeLockRules,
} from "../src/agents/lockdown.ts"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost, git, PROVIDER, routingHost } from "./harness.mjs"

const exists = (p) => access(p).then(() => true, () => false)

const known = { cause_known: true, design_choice: false }

function areaMarkdown(repos, { title = "Billing", prose = "Repos in this area.\n" } = {}) {
  const lines = ["---", "repos:"]
  for (const repo of repos) {
    lines.push(`  - name: ${repo.name}`)
    if (repo.path) lines.push(`    path: ${repo.path}`)
    if (repo.clone) lines.push(`    clone: ${repo.clone}`)
    if (repo.branch) lines.push(`    branch: ${repo.branch}`)
    if (repo.notes) lines.push(`    notes: ${repo.notes}`)
    if (repo.branchTemplate || repo.install) {
      lines.push("    settings:")
      if (repo.branchTemplate) lines.push(`      branchTemplate: ${repo.branchTemplate}`)
      if (repo.install) lines.push(`      install: ${repo.install}`)
    }
  }
  lines.push("---", "", `# ${title}`, "", prose)
  return lines.join("\n")
}

// A task sized, rated, briefed and given a worktree: ready to delegate.
async function ready(h, task = "T-1") {
  await h.size({ task, paths: [h.invoice, h.tax, h.contract] })
  await h.rate({ task, files: [h.invoice], ...known })
  await h.stakes({ task, stakes: "high" })
  await h.brief(task)
  await h.worktree({ task, repo: "app" })
  return path.join(h.home, "repos/app.wt", task)
}

test("registers the built-in agents with their permission rules", async () => {
  const h = await fullHost({ discoverAgents: false })
  assert.deepEqual(Object.keys(h.agents), ["chief", "scout", "worker", "reviewer", "pr-creator"])
  const rules = (id) => h.agents[id].permissions.map((r) => `${r.action} ${r.resource} ${r.effect}`)
  assert.deepEqual(rules("chief"), [
    "* * allow",
    "edit * deny", "edit .chief/** allow", "edit wiki/** allow", "edit areas/** allow",
    "subagent * deny", "subagent scout allow", "subagent worker allow", "subagent reviewer allow", "subagent pr-creator allow",
    "question * allow",
    "shell * allow",
    "external_directory * allow",
    "shell git push * deny",
  ])
  assert.match(h.agents.chief.system, /never edit product code/i)
  assert.match(h.agents.chief.system, /Favour sub-agents/i)
  assert.doesNotMatch(h.agents.chief.system, /skip the worker and implement/)
  assert.deepEqual(
    (await fullHost({ chiefSelfImpl: false, discoverAgents: false })).agents.chief.permissions
      .map((r) => `${r.action} ${r.resource} ${r.effect}`)
      .filter((line) => line.startsWith("edit ")),
    ["edit * deny", "edit .chief/** allow", "edit wiki/** allow", "edit areas/** allow"],
  )
  assert.deepEqual(rules("reviewer"), ["* * allow", "edit * deny", "shell git push * deny"])
  assert.deepEqual(rules("pr-creator"), ["* * allow", "edit * deny", "edit .chief/** allow", "shell git push * deny"])
  assert.equal(h.agents.scout.permissions.some((rule) => String(rule.resource).includes("context")), false)
  assert.match(h.agents.scout.system, /do not choose the repo, the size, or the next step/i)
  assert.match(h.agents.scout.system, /paths you read, what you found, and what you ruled out/)
  assert.doesNotMatch(h.agents.worker.system, /context file/)
  assert.match(h.agents.chief.system, /session Goal\/Scope plus that task's slice|brief is the whole task/)
  assert.deepEqual(rules("worker"), ["* * allow", "question * allow", "external_directory * allow", "shell git push * deny"])
  assert.equal(h.agents.chief.mode, "primary")
  assert.equal(h.agents.worker.mode, "all")
  assert.match(h.agents.chief.system, /task_worktree/)
  assert.deepEqual(Object.keys((await fullHost({ agents: false })).agents), [])
})

test("delegate and discovery add per-id allows and chief table rows", async () => {
  const h = await fullHost({
    delegate: { "[pr]": { agent: "pr", work: true } },
    listedAgents: [
      { id: "pr", mode: "subagent", description: "Opens pull requests" },
      { id: "docs", mode: "subagent", description: "Writes release notes" },
    ],
  })
  const rules = h.agents.chief.permissions.map((r) => `${r.action} ${r.resource} ${r.effect}`)
  assert.equal(rules.includes("subagent pr allow"), true)
  assert.equal(rules.includes("subagent docs allow"), true)
  assert.equal(rules.includes("subagent * allow"), false)
  assert.match(h.agents.chief.system, /`\[pr\]`/)
  assert.match(h.agents.chief.system, /`\[agent\/docs\]`/)
  assert.match(h.agents.chief.system, /Writes release notes/)
  assert.match(h.agents.chief.system, /work: true/)
  assert.match(h.agents.chief.system, /allowAgents|agents\.allow/)
  assert.match(h.agents.chief.system, /discoverAgents|agents\.discover/)
  assert.match(h.agents.chief.system, /delegate|agents\.map/)
})

test("configured delegate labels sit in the chief label table", async () => {
  const h = await fullHost({
    agents: { map: { "[azdo]": "azdo" }, discover: false },
    listedAgents: [{ id: "azdo", mode: "subagent", description: "Azure DevOps pull requests" }],
  })
  const table = h.agents.chief.system.split("## Delegating")[1]?.split("For an implementation task")[0] ?? ""
  assert.match(table, /\| `\[azdo\]` \| azdo/)
  assert.match(h.agents.chief.system, /defined in OpenCode, outside this plugin/)
  assert.match(h.agents.chief.system, /allowAgents/)
  assert.match(h.agents.chief.system, /discoverAgents/)
  assert.match(h.agents.chief.system, /delegate/)
  assert.match(h.agents.chief.system, /"work"\?: boolean/)
})

test("each part can be switched off", async () => {
  const h = await routingHost({ sizing: false, complexity: false })
  assert.deepEqual(Object.keys(h.tools), h.toolNames)
  assert.equal((await h.delegate("worker", "[impl/normal] fix the rounding")).model, `${PROVIDER}/tier-mid`)
  assert.equal((await h.delegate("scout", "[gather] anything")).prompt, "P")
  const sized = await routingHost({ complexity: false })
  assert.deepEqual(Object.keys(sized.tools), sized.toolNames)
  assert.match(await sized.size({ task: "T-1", paths: sized.small }), /No gathering\. Next: send the worker\./)
  assert.equal((await sized.delegate("worker", "[impl/high] T-1 x")).description, `[impl] T-1 x · ${PROVIDER}/tier-mid`)
  const prompts = (await fullHost({ worktrees: false, briefs: false, push: "allow" })).agents
  assert.doesNotMatch(prompts.chief.system, /task_worktree|Brief format|never push|asks the user for approval/)
  const installed = await fullHost()
  assert.deepEqual(Object.keys(installed.tools), installed.toolNames)
  assert.equal(installed.toolNames.includes("ticket_draft"), false)
  const workflow = await fullHost({ useDefaultWorkflow: true })
  assert.equal(workflow.toolNames.includes("ticket_draft"), true)
  assert.match(workflow.agents.chief.system, /Skip with `brief_grill` and a one-line reason/)
  assert.match(workflow.agents.chief.system, /A single known fix does not need a spec/)
  assert.match(workflow.agents.chief.system, /\[review\/standards\]/)
  assert.match(workflow.agents.chief.system, /none and a reason/)
  const spec = await fullHost({ features: { spec: true } })
  assert.deepEqual(Object.keys(spec.tools), spec.toolNames)
  assert.equal(spec.toolNames.includes("spec_write"), true)
  assert.equal(spec.toolNames.includes("ticket_draft"), true)
  assert.equal(spec.toolNames.includes("ticket_approve"), true)
  assert.deepEqual(Object.keys(installed.commands).sort(), ["chief", "chief-check", "chief-close", "chief-close-brief", "chief-doctor", "chief-explain", "chief-history", "chief-init", "chief-recover", "chief-resume", "profile"])
  const narrowed = await fullHost({ status: false, init: false, areas: false })
  assert.deepEqual(Object.keys(narrowed.tools), narrowed.toolNames)
  assert.deepEqual(Object.keys((await fullHost({ status: false, init: false })).commands), ["profile"])
  const bare = await fullHost({ briefs: false, status: false, init: false, areas: false })
  assert.deepEqual(Object.keys(bare.tools), bare.toolNames)
  assert.match((await fullHost()).agents.chief.system, /repo_index|area file/)
  assert.match((await fullHost()).agents.chief.system, /task_close/)
  assert.match((await fullHost()).agents.chief.system, /task_open/)
  assert.match((await fullHost()).agents.chief.system, /brief_ensure/)
  assert.match((await fullHost()).agents.chief.system, /Always pass `doneWhen`.*and `ac` on `task_open`/)
  assert.match((await fullHost()).agents.chief.system, /grep-verified/)
  assert.match((await fullHost()).agents.chief.system, /\[map\]/)
  assert.match((await fullHost()).agents.scout.system, /area file|repo_index/)
  assert.match((await fullHost()).agents.scout.system, /\[map\]/)
  assert.match((await fullHost()).agents.scout.system, /grep-verified/)
  assert.doesNotMatch((await fullHost({ areas: false })).agents.chief.system, /repo_index|area file/)
  assert.doesNotMatch((await fullHost({ briefs: false })).agents.chief.system, /Always pass `doneWhen`/)
})

test("full host default profile routing uses the balanced worker", async () => {
  const h = await fullHost({ chiefSelfImpl: false })
  assert.deepEqual(Object.keys(h.tools), h.toolNames)
  await h.size({ task: "T-1", paths: [h.note] })
  await h.rate({ task: "T-1", files: [h.note], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1")
  const sent = await h.delegate("worker", "[impl/low] T-1 tidy the wiki")
  assert.equal(sent.model, `${PROVIDER}/tier-mid`)
  assert.match(sent.description, /^\[impl\] T-1/)
  assert.match(await h.taskFile("T-1"), /^tier: worker$/m)
})

test("task_worktree creates a worktree of the sub-repo with git", async () => {
  const h = await fullHost()
  const expected = path.join(h.home, "repos/app.wt/T-1")
  assert.equal(
    await h.worktree({ task: "T-1", repo: "app" }),
    `Worktree: ${expected} on branch task/T-1 (created).\nStarted from origin/main.\nRecorded. Every [impl/*] and [review] for T-1 will run inside it.`,
  )
  assert.equal(git(expected, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1")
  assert.match(git(h.app, "worktree", "list"), /app\.wt\/T-1/)
  assert.match(await h.worktree({ task: "T-1", repo: "app" }), /Already recorded\./)
  const record = JSON.parse(await readFile(await h.located("worktrees/T-1.json"), "utf8"))
  assert.deepEqual([record.repo, record.clone, record.path, record.branch, record.created], ["app", h.app, expected, "task/T-1", true])
  assert.equal(record.base, "origin/main")
  assert.equal(record.baseCommit, git(h.app, "rev-parse", "origin/main"))
  const task = await h.taskFile("T-1")
  assert.ok(task.includes(`worktree: ${expected}`))
  assert.match(task, /base: origin\/main/)
  assert.match(task, new RegExp(`base_commit: ${record.baseCommit}`))
  assert.equal(await exists(h.state("routing.jsonl")), false)
  await h.worktree({ task: "T-2", repo: "app", branch: "feat/two", base: "main" })
  assert.equal(git(path.join(h.home, "repos/app.wt/T-2"), "rev-parse", "--abbrev-ref", "HEAD"), "feat/two")
  const second = JSON.parse(await readFile(await h.located("worktrees/T-2.json"), "utf8"))
  assert.equal(second.base, "origin/main")
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "app", branch: "feat/three", base: "feat/other" }),
    /Worktrees always start from origin\/main/,
  )
})

test("task_worktree always starts from origin/statusBase, not a drifted local main", async () => {
  const h = await fullHost()
  const tip = git(h.app, "rev-parse", "origin/main")
  await writeFile(path.join(h.app, "local-only.txt"), "stale\n")
  git(h.app, "add", "-A")
  git(h.app, "commit", "-q", "-m", "local only on main")
  assert.notEqual(git(h.app, "rev-parse", "main"), tip)
  await h.worktree({ task: "T-1", repo: "app", base: "origin/main" })
  const worktree = path.join(h.home, "repos/app.wt/T-1")
  assert.equal(git(worktree, "rev-parse", "HEAD"), tip)
  const record = JSON.parse(await readFile(await h.located("worktrees/T-1.json"), "utf8"))
  assert.equal(record.base, "origin/main")
  assert.equal(record.baseCommit, tip)
})

test("task_worktree adopts an existing worktree and refuses what is not one", async () => {
  const h = await fullHost()
  const mine = path.join(h.home, "repos/app-hotfix")
  git(h.app, "worktree", "add", "-q", "-b", "hotfix", mine)
  assert.match(await h.worktree({ task: "T-1", repo: "app", path: mine }), /on branch hotfix \(adopted\)\.\nRecorded\./)
  await assert.rejects(h.worktree({ task: "T-2", repo: "app", path: mine }), /is the worktree of T-1\. One task per worktree\./)
  await assert.rejects(h.worktree({ task: "T-1", repo: "app" }), /T-1 already has the worktree .*app-hotfix\. Call task_worktree_remove first/)
  await assert.rejects(h.worktree({ task: "T-3", repo: "missing" }), /no clone URL in an area pointer for "missing"|No sub-repo at .*repos\/missing/)
  await mkdir(path.join(h.home, "repos/plain"))
  await assert.rejects(h.worktree({ task: "T-3", repo: "plain" }), /is not a git repository of its own/)
  await assert.rejects(h.worktree({ task: "T-3", repo: ".." }), /is not a git repository of its own/)
  await assert.rejects(h.worktree({ task: "T-3", repo: "app", path: path.join(h.home, "elsewhere") }), /is outside the sub-repo root/)
  const free = path.join(h.home, "repos/app-free")
  git(h.app, "worktree", "add", "-q", "-b", "free", free)
  await assert.rejects(h.worktree({ task: "T-3", repo: "contract", path: free }), /is not a worktree of .*repos\/contract/)
  await assert.rejects(h.worktree({ task: "T-3", repo: "app", path: path.join(h.app, "src") }), /is not the top of a git worktree/)
  await assert.rejects(h.worktree({ task: "bad id", repo: "app" }), /is not a task id/)
  const detached = path.join(h.home, "repos/app-detached")
  git(h.app, "worktree", "add", "-q", "--detach", detached)
  await assert.rejects(h.worktree({ task: "T-3", repo: "app", path: detached }), /has a detached HEAD\. Put it on a branch first: git -C .* switch -c task\/T-3/)
})

test("task_worktree_remove removes what was created and leaves what was adopted", async () => {
  const h = await fullHost()
  const made = path.join(h.home, "repos/app.wt/T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  await writeFile(path.join(made, "scratch.txt"), "x")
  await assert.rejects(h.removeWorktree({ task: "T-1" }), /has uncommitted changes/)
  await rm(path.join(made, "scratch.txt"))
  assert.match(await h.removeWorktree({ task: "T-1" }), /^T-1: removed .*app\.wt\/T-1; deleted the merged branch task\/T-1\.$/)
  assert.doesNotMatch(git(h.app, "worktree", "list"), /app\.wt/)
  await assert.rejects(h.removeWorktree({ task: "T-1" }), /No worktree recorded for T-1/)

  await h.worktree({ task: "T-2", repo: "app" })
  const two = path.join(h.home, "repos/app.wt/T-2")
  await writeFile(path.join(two, "new.ts"), "x")
  git(two, "add", "-A")
  git(two, "commit", "-q", "-m", "work")
  assert.match(await h.removeWorktree({ task: "T-2" }), /kept the branch task\/T-2: it is not merged/)

  const mine = path.join(h.home, "repos/app-hotfix")
  git(h.app, "worktree", "add", "-q", "-b", "hotfix", mine)
  await h.worktree({ task: "T-3", repo: "app", path: mine })
  assert.match(await h.removeWorktree({ task: "T-3" }), /was adopted, not created here, so it is left in place/)
  assert.match(git(h.app, "worktree", "list"), /app-hotfix/)
})

test("an implementation needs a brief and, if it touches a sub-repo, a worktree", async () => {
  const h = await fullHost()
  await h.size({ task: "T-1", paths: [h.invoice, h.tax, h.contract] })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No brief for T-1\./)
  await h.brief("T-1", "# T-1\nGoal: x\n")
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /incomplete \(Scope; Done when\)/)
  await h.brief("T-1", "# T-1\nGoal: x\nScope: x\nDone when: true\n")
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /accepted form: Done when: `npm test`/)
  await h.brief("T-1")
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No worktree recorded for T-1, which touches app, contract under .*repos\. Call task_worktree/)
  await assert.rejects(h.delegate("reviewer", "[review] T-1"), /No worktree recorded for T-1/)
  await h.worktree({ task: "T-1", repo: "app" })
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const worktree = path.join(h.home, "repos/app.wt/T-1")
  const lines = sent.prompt.split("\n\n")
  assert.equal(lines[0], "P")
  assert.equal(lines[1], `Brief: ${await h.located("briefs/T-1.md")}. Read it first; it is the whole task.`)
  assert.equal(lines[2], `Worktree: ${worktree} on branch task/T-1. Your session has been moved there, so its AGENTS.md and skills are loaded. Work only inside it.`)
  assert.match(lines[3], new RegExp(`^Report: write ${await h.located("reports/T-1.md")}, then reply in at most 10 lines: status`))
  assert.match(lines[4], /^Ref: cos-[0-9a-f]{8}$/)
  assert.equal(lines.length, 5)
})

test("a task with no records needs a worktree; a task that stays in the home repo does not", async () => {
  const h = await fullHost({ sizing: false, complexity: false })
  await h.brief("T-1")
  await assert.rejects(h.delegate("worker", "[impl/normal] T-1 x"), /No worktree recorded for T-1\. Call task_worktree/)
  const home = await fullHost()
  await home.size({ task: "T-2", paths: [home.note] })
  await home.rate({ task: "T-2", files: [home.note], ...known })
  await home.stakes({ task: "T-2", stakes: "high" })
  await home.brief("T-2")
  const sent = await home.delegate("worker", "[impl/low] T-2 tidy the wiki")
  assert.doesNotMatch(sent.prompt, /Worktree:/)
  const child = await home.start(sent)
  assert.equal(home.world.sessions[child], undefined)
  const task = await home.taskFile("T-2")
  assert.match(task, new RegExp(`session: ${child}`))
  assert.doesNotMatch(task, /^worktree:/m)
  assert.equal(await exists(home.state("routing.jsonl")), false)
})

test("a task changes one repository, and its worktree must still exist", async () => {
  const h = await fullHost()
  await h.size({ task: "T-1", paths: [h.invoice, h.contract] })
  await h.rate({ task: "T-1", files: [h.invoice, h.contract], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /T-1 changes files outside its worktree's repository \(app\): .*api-contract\.md\. One task per repository/)
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.delegate("worker", "[impl/low] T-1 x")
  await rm(path.join(h.home, "repos/app.wt/T-1"), { recursive: true })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /The worktree recorded for T-1 .* no longer exists/)
})

test("the child is moved into its worktree before it starts", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const child = await h.start(sent)
  assert.equal(h.world.sessions[child], worktree)
  const task = await h.taskFile("T-1")
  assert.match(task, new RegExp(`session: ${child}`))
  assert.match(task, /^label: impl$/m)
  assert.ok(task.includes(`worktree: ${worktree}`))
  await h.idle(h.at, child)
  const result = { content: "done", metadata: {} }
  await h.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: sent, result,
  })
  assert.match(result.content, /Chief of staff: Routed \[impl\] T-1 via worker on profile balanced/)
  assert.match(result.content, /Chief of staff: Bound T-1 to repos\/app\.wt\/T-1/)
  assert.match(result.content, /Chief of staff: Locked edits to repos\/app\.wt\/T-1/)
  assert.doesNotMatch(result.content, /mismatch/)
  assert.match(result.content, /No report file\./)
  assert.match(result.content, /\n\ndone$/)
  // A reference is used once: a second prompt carrying it moves nothing.
  h.world.sessions["other"] = "elsewhere"
  await h.at.hooks.prompt({ sessionID: "other", prompt: { text: sent.prompt } })
  assert.equal(h.world.sessions["other"], "elsewhere")
  // A follow-up to the same child is not moved again and carries no reference.
  const again = await h.delegate("worker", "[impl/low] T-1 more", { child })
  assert.equal(again.prompt, "P")
})

test("worktree lock rules deny the home and clone, then allow the worktree", () => {
  const rules = worktreeLockRules({
    home: "/home/proj",
    worktree: "/home/proj/repos/app.wt/T-1",
    clone: "/home/proj/repos/app",
  })
  assert.deepEqual(rules, [
    { action: "edit", resource: "/home/proj/**", effect: "deny" },
    { action: "edit", resource: "/home/proj", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app/**", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app.wt/T-1/**", effect: "allow" },
    { action: "edit", resource: "/home/proj/repos/app.wt/T-1", effect: "allow" },
  ])
})

test("an axis reviewer lock denies the worktree and allows only the report", () => {
  const report = "/home/proj/.chief/sessions/s/reports/T-1-standards.md"
  assert.deepEqual(worktreeLockRules({
    home: "/home/proj",
    worktree: "/home/proj/repos/app.wt/T-1",
    clone: "/home/proj/repos/app",
    report,
  }), [
    { action: "edit", resource: "/home/proj/**", effect: "deny" },
    { action: "edit", resource: "/home/proj", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app/**", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app.wt/T-1/**", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app.wt/T-1", effect: "deny" },
    { action: "edit", resource: report, effect: "allow" },
  ])
})

test("a successful move locks session permissions to the worktree", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  assert.equal(h.world.updates.length, 1)
  const update = h.world.updates[0]
  assert.equal(update.sessionID, child)
  assert.ok(update.permissions.some((rule) => rule.resource === `${h.home}/**` && rule.effect === "deny"))
  assert.ok(update.permissions.some((rule) => rule.resource === `${h.app}/**` && rule.effect === "deny"))
  assert.ok(update.permissions.some((rule) => rule.resource === `${worktree}/**` && rule.effect === "allow"))
})

test("an axis reviewer may write its report and no other file", async () => {
  const h = await fullHost({ features: { reviewAxes: true } })
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("reviewer", "[review/standards] T-1"))
  const rules = h.world.updates.at(-1).permissions
  const report = rules.find((rule) => rule.action === "edit" && rule.effect === "allow").resource
  assert.match(report, /reports\/T-1-standards\.md$/)
  assert.ok(rules.some((rule) => rule.resource === `${worktree}/**` && rule.effect === "deny"))
  assert.equal(rules.filter((rule) => rule.effect === "allow").length, 1)
  const there = await h.boot(worktree)
  const event = {
    sessionID: child,
    agent: "reviewer",
    system: [],
    messages: [],
    tools: { read: {}, write: {}, edit: {}, patch: {}, apply_patch: {}, multiedit: {}, shell: {} },
    options: {},
  }
  await there.hooks.context(event)
  assert.ok(event.tools.write)
  assert.equal("edit" in event.tools, false)
  assert.equal("patch" in event.tools, false)
  assert.equal("apply_patch" in event.tools, false)
  assert.equal("multiedit" in event.tools, false)
  await there.hooks["execute.before"]({
    tool: "write",
    agent: "reviewer",
    sessionID: child,
    input: { filePath: report },
    id: "w1",
    messageID: "m1",
  })
  await assert.rejects(
    there.hooks["execute.before"]({
      tool: "write",
      agent: "reviewer",
      sessionID: child,
      input: { path: `${worktree}/src/invoice.ts` },
      id: "w2",
      messageID: "m1",
    }),
    /only use the write tool on its report/,
  )
  await assert.rejects(
    there.hooks["execute.before"]({
      tool: "edit",
      agent: "reviewer",
      sessionID: child,
      input: { path: report },
      id: "w3",
      messageID: "m1",
    }),
    /only use the write tool on its report/,
  )
  const evaluate = h.at.hooks["permission.evaluate"]
  const allowed = { sessionID: child, action: "edit", effect: "allow", resources: [report], message: "pending" }
  await evaluate(allowed)
  assert.equal(allowed.effect, "allow")
  assert.equal(allowed.message, undefined)
  const product = { sessionID: child, action: "edit", effect: "allow", resources: [`${worktree}/src/invoice.ts`] }
  await evaluate(product)
  assert.equal(product.effect, "ask")
})

test("a reviewer with no report still cannot write", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("reviewer", "[review] T-1"))
  const there = await h.boot(worktree)
  await assert.rejects(
    there.hooks["execute.before"]({
      tool: "write",
      agent: "reviewer",
      sessionID: child,
      input: { path: `${worktree}/src/a.ts` },
      id: "w1",
      messageID: "m1",
    }),
    /no report to write/,
  )
})

test("a failed move does not lock permissions", async () => {
  const h = await fullHost()
  await ready(h)
  h.world.moveFails = true
  await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  assert.equal(h.world.updates.length, 0)
})

test("missing session.update fails soft", async () => {
  assert.equal(await applyWorktreeLock({}, { sessionID: "s", home: "/h", worktree: "/w" }), "missing")
})

test("session.update errors fail soft", async () => {
  assert.equal(
    await applyWorktreeLock(
      { session: { update: async () => { throw new Error("nope") } } },
      { sessionID: "s", home: "/h", worktree: "/w" },
    ),
    "skipped",
  )
})

test("high-stakes evaluate escalates shell and edit to ask", async () => {
  const h = await fullHost()
  await ready(h)
  await h.stakes({ task: "T-1", stakes: "high" })
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  const evaluate = h.at.hooks["permission.evaluate"]
  assert.ok(evaluate)
  const edit = { sessionID: child, action: "edit", effect: "allow", resources: ["src/a.ts"] }
  await evaluate(edit)
  assert.equal(edit.effect, "ask")
  assert.match(edit.message, /High-stakes task: approve this edit/)
  const shell = { sessionID: child, action: "shell", effect: "allow", resources: ["npm test"] }
  await evaluate(shell)
  assert.equal(shell.effect, "ask")
  assert.match(shell.message, /High-stakes task: approve this shell command/)
  const read = { sessionID: child, action: "read", effect: "allow", resources: ["src/a.ts"] }
  await evaluate(read)
  assert.equal(read.effect, "allow")
  const low = await fullHost({ chiefSelfImpl: false })
  await ready(low)
  await low.stakes({ task: "T-1", stakes: "low" })
  const lowChild = await low.start(await low.delegate("worker", "[impl/low] T-1 x"))
  const allowed = { sessionID: lowChild, action: "edit", effect: "allow", resources: ["src/a.ts"] }
  await low.at.hooks["permission.evaluate"](allowed)
  assert.equal(allowed.effect, "allow")
})

test("a question permission ask is allowed, including when worktrees are off", async () => {
  const h = await fullHost()
  const ask = { sessionID: "ses", action: "question", effect: "ask", resources: ["*"] }
  await h.at.hooks["permission.evaluate"](ask)
  assert.equal(ask.effect, "allow")
  const denied = { sessionID: "ses", action: "question", effect: "deny", resources: ["*"] }
  await h.at.hooks["permission.evaluate"](denied)
  assert.equal(denied.effect, "deny")
  const edit = { sessionID: "ses", action: "edit", effect: "ask", resources: ["src/a.ts"] }
  await h.at.hooks["permission.evaluate"](edit)
  assert.equal(edit.effect, "ask")
  const off = await fullHost({ worktrees: false })
  const again = { sessionID: "ses", action: "question", effect: "ask", resources: ["*"] }
  await off.at.hooks["permission.evaluate"](again)
  assert.equal(again.effect, "allow")
  allowQuestion(denied)
  assert.equal(denied.effect, "deny")
  const report = { sessionID: "ses", action: "edit", effect: "ask", resources: ["/tmp/reports/T-1-standards.md"], message: "High-stakes task: approve this edit before it runs." }
  allowReviewerReport(report, "/tmp/reports/T-1-standards.md")
  assert.equal(report.effect, "allow")
  assert.equal(report.message, undefined)
  const other = { sessionID: "ses", action: "edit", effect: "ask", resources: ["src/a.ts"] }
  allowReviewerReport(other, "/tmp/reports/T-1-standards.md")
  assert.equal(other.effect, "ask")
  const deniedEdit = { sessionID: "ses", action: "edit", effect: "deny", resources: ["/tmp/reports/T-1-standards.md"] }
  allowReviewerReport(deniedEdit, "/tmp/reports/T-1-standards.md")
  assert.equal(deniedEdit.effect, "deny")
  assert.equal(await installQuestionHook({}), "missing")
})

test("missing permission.hook fails soft", async () => {
  const event = { sessionID: "s", action: "edit", effect: "allow" }
  escalateHighStakes(event, true)
  assert.equal(event.effect, "ask")
  assert.equal(await installHighStakesHook({}, async () => true), "missing")
  assert.equal(
    await installHighStakesHook(
      { permission: { hook: async () => { throw new Error("nope") } } },
      async () => true,
    ),
    "skipped",
  )
})

test("the worktree's own plugin instance lets the child work and records where it ran", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  const there = await h.boot(worktree)
  assert.deepEqual(Object.keys(there.tools), h.toolNames)
  assert.ok(there.tools.task_pr, "the worktree instance must expose task_pr")
  assert.deepEqual(Object.keys(there.agents), ["chief", "scout", "worker", "reviewer", "pr-creator"])
  await h.use(there, child, "edit", { path: "src/invoice.ts" })
  await h.use(there, child, "subagent", { agent: "worker", description: "no label" })
  await h.idle(there, child)
  assert.match(await h.taskFile("T-1"), /status: running/)
  await h.putState("reports/T-1.md", "status: done\n")
  await h.idle(there, child)
  assert.match(await h.taskFile("T-1"), /status: in-review/)
  // A session the plugin did not start is left alone.
  await h.use(there, "someone-else", "edit", {})
  await h.idle(there, "someone-else")
  assert.match(await h.taskFile("T-1"), new RegExp(`session: ${child}`))
  assert.equal(await exists(h.state("routing.jsonl")), false)
  assert.equal(await exists(h.state("context/T-1.md")), false)
})

test("a child that is not in its worktree can do nothing but move there", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  h.world.moveFails = true
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  for (const tool of ["edit", "shell", "skill", "read"])
    await assert.rejects(h.use(h.at, child, tool, {}), new RegExp(`This session must work in ${worktree}, not ${h.home}\\. Call opencode_session_move`))
  await h.use(h.at, child, "opencode_session_move", { directory: worktree })
  await h.idle(h.at, child)
  const failed = { content: "stuck", metadata: {} }
  await h.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: {}, result: failed,
  })
  assert.match(failed.content, /Could not move T-1 into/)
  assert.match(failed.content, /ran in the home repo, not the worktree on its task \(repos\/app\.wt\/T-1\)/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
  // The same holds if it moves into some other worktree.
  await h.worktree({ task: "T-9", repo: "app" })
  const other = await h.boot(path.join(h.home, "repos/app.wt/T-9"))
  await assert.rejects(h.use(other, child, "edit", {}), /This session must work in .*app\.wt\/T-1, not .*app\.wt\/T-9/)
  await h.use(other, child, "opencode_session_move", {})
})

test("a review is a fresh session in the same worktree, with no report file", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  await assert.rejects(h.delegate("reviewer", "[review] T-1", { child: "child-1" }), /A review starts a fresh session\. Send \[review\] without a sessionID\./)
  await assert.rejects(h.delegate("reviewer", "[review]"), /Put the task id straight after the label/)
  const sent = await h.delegate("reviewer", "[review] T-1")
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`)
  assert.match(sent.prompt, /Brief: .*\.chief\/sessions\/.*\/briefs\/T-1\.md/)
  assert.match(sent.prompt, new RegExp(`Worktree: ${worktree} on branch task/T-1`))
  assert.match(sent.prompt, /Reply in at most 10 lines: verdict \(approve or changes-needed\)/)
  assert.doesNotMatch(sent.prompt, /Report:/)
  const child = await h.start(sent)
  assert.equal(h.world.sessions[child], worktree)
  assert.match(await h.taskFile("T-1"), /label: review/)
  assert.doesNotMatch(await h.taskFile("T-1"), /review: finished/)
})

test("a high task stays open until its review has finished", async () => {
  const h = await fullHost()
  await h.size({ task: "T-1", paths: [h.invoice] })
  await h.rate({ task: "T-1", files: [h.invoice], cause_known: true, design_choice: true })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const worktree = path.join(h.home, "repos/app.wt/T-1")
  const impl = await h.start(await h.delegate("worker", "[impl/high] T-1 x"))
  const there = await h.boot(worktree)
  await h.putState("reports/T-1.md", "status: done\n")
  await h.idle(there, impl)
  assert.match(await h.taskFile("T-1"), /status: in-review/)
  assert.doesNotMatch(await h.taskFile("T-1"), /review: finished/)
  assert.match(await h.status({ task: "T-1" }), /T-1\t-\tin-review\t/)
  const review = await h.start(await h.delegate("reviewer", "[review] T-1"))
  await h.idle(there, review)
  const after = await h.taskFile("T-1")
  assert.match(after, /review: finished/)
  assert.match(after, /findings: pending/)
  assert.match(after, /status: done/)
  assert.match(after, /"level":"high"/)
  assert.match(after, /"load":"light"/)
  assert.match(after, /base: origin\/main/)
  assert.match(await h.status({ task: "T-1" }), /T-1\t-\tdone\t/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
  assert.equal(await exists(h.state("size")), false)
  assert.equal(await exists(h.state("complexity")), false)
  assert.equal(await exists(h.state("context")), false)
})

test("git push is refused for every agent, in the home repo and in a worktree", async () => {
  const h = await fullHost()
  const there = await h.boot(await ready(h))
  const shell = (instance, command) => h.use(instance, "anyone", "shell", { command })
  for (const command of ["git push", "git push origin HEAD", "git -C repos/app push", "cd repos/app && git push -u origin x", "git --no-pager push", "git -c a.b=c push"]) {
    await assert.rejects(shell(h.at, command), /Pushing is left to the user/, command)
    await assert.rejects(shell(there, command), /Pushing is left to the user/, command)
  }
  for (const command of ["git stash push", "git log --grep push", "git status", "npm run push", "git commit -m push-fix"]) await shell(h.at, command)
  const off = await fullHost({ push: "allow" })
  await off.use(off.at, "anyone", "shell", { command: "git push" })
  assert.equal(off.world.asks.length, 0)
  // Legacy denyPush: false still maps to allow.
  const legacy = await fullHost({ denyPush: false })
  await legacy.use(legacy.at, "anyone", "shell", { command: "git push" })
})

test("push: ask prompts the user and respects a denial", async () => {
  const h = await fullHost({ push: "ask" })
  assert.match(h.agents.chief.system, /A push asks the user for approval/)
  assert.doesNotMatch(h.agents.chief.permissions.map((r) => `${r.action} ${r.resource} ${r.effect}`).join("\n"), /git push \* deny/)
  await h.use(h.at, "anyone", "shell", { command: "git push origin HEAD" })
  assert.equal(h.world.asks.length, 1)
  assert.equal(h.world.asks[0].action, "shell")
  assert.deepEqual(h.world.asks[0].resources, ["git push origin HEAD"])
  assert.deepEqual(h.world.asks[0].save, ["git push *"])
  h.world.askDenied = true
  await assert.rejects(h.use(h.at, "anyone", "shell", { command: "git push" }), /Permission denied by user/)
})

test("task_worktree writes a task file, and idle updates its status", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  let file = await h.taskFile("T-1")
  assert.match(file, /^---\nstatus: queued\nrepo: app\nworktree: .*\nbranch: task\/T-1\n/)
  assert.match(file, /^# T-1$/m)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const child = await h.start(sent)
  file = await h.taskFile("T-1")
  assert.match(file, /status: running/)
  assert.match(file, new RegExp(`session: ${child}`))
  await h.putState("reports/T-1.md", "# T-1\nstatus: done\n")
  // The home instance is not the run after a successful move, so its idle leaves the task running.
  await h.idle(h.at, child)
  assert.match(await h.taskFile("T-1"), /status: running/)
  await h.idle(await h.boot(worktree), child)
  file = await h.taskFile("T-1")
  assert.match(file, /status: in-review/)
  assert.equal(h.world.sessions[child], worktree)
})

test("task_status refreshes from git and orders decisions first", async () => {
  const h = await fullHost()
  await ready(h, "T-1")
  await ready(h, "T-2")
  const two = path.join(h.home, "repos/app.wt/T-2")
  await writeFile(path.join(two, "new.ts"), "x")
  git(two, "add", "-A")
  git(two, "commit", "-q", "-m", "work")
  await h.putState("reports/T-2.md", "status: needs-decision\nDecide: ship or not\n")
  await h.putState("tasks/T-3.md", "---\nstatus: blocked\n---\n# Stuck\n")
  const out = await h.status({})
  assert.match(out, /Updated \.chief\/sessions\//)
  assert.match(out, /^task\ttitle\tstatus\tagent\tmodel\tmatch\t/)
  const lines = out.trim().split("\n").slice(1)
  assert.match(lines[0], /^T-2\t-\tneeds-decision\t-\t-\t-\tapp\ttask\/T-2\tclean\tahead=1/)
  assert.match(lines[1], /^T-3\tStuck\tblocked\t-\t-\t-\t-/)
  assert.match(lines[2], /^T-1\t-\tqueued\t-\t-\t-\tapp\ttask\/T-1\tclean\tahead=0/)
  assert.match(await h.taskFile("T-2"), /status: needs-decision/)
  assert.match(await h.status({ task: "T-1" }), /^task\ttitle[\s\S]*\nT-1\t-\tqueued\t-\t-\t-\t/)
})

test("task_status prints brief_session, brief path and pr_url", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Status sprint", slug: "status-sprint", session: "ses_status" })
  await h.open({
    title: "Print brief link",
    task: "print-brief",
    session: "ses_status",
    doneWhen: "`npm test`",
    ac: "WHEN status is read, the system SHALL name the brief.",
  })
  const unbound = await h.status({ task: "print-brief" })
  assert.match(unbound, /\tbrief_session\tbrief_path\tpr_url/)
  assert.match(unbound, /print-brief\t[\s\S]*\tstatus-sprint\tsessions\/status-sprint\/brief\.md\t-/)
  await upsertTask(openStore(h.home, h.stateDir), "print-brief", {
    prUrl: "https://github.com/org/app/pull/7",
  })
  const withPr = await h.status({ task: "print-brief" })
  assert.match(withPr, /\tstatus-sprint\tsessions\/status-sprint\/brief\.md\thttps:\/\/github.com\/org\/app\/pull\/7/)
})

test("/chief-init creates the home skeleton without overwriting", async () => {
  const h = await fullHost()
  const msg = await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  assert.match(msg.text, /Chief of staff home initialised/)
  assert.match(msg.text, /Installed locally in this repo/)
  assert.match(msg.text, /\.opencode\/agents/)
  assert.match(msg.text, /running default agent is now chief/)
  assert.match(await readFile(path.join(h.home, ".opencode/agents/chief.md"), "utf8"), /mode: primary/)
  for (const name of ["scout", "worker", "reviewer"])
    assert.equal(await exists(path.join(h.home, ".opencode/agents", `${name}.md`)), true)
  assert.match(msg.text, /Created:.*\.chief\/sessions\//)
  assert.equal(h.world.defaultAgent, "chief")
  assert.match(await readFile(path.join(h.home, "AGENTS.md"), "utf8"), /\.chief\/.*wiki\//s)
  assert.match(await readFile(path.join(h.home, "AGENTS.md"), "utf8"), /areas\//)
  assert.match(await readFile(path.join(h.home, "AGENTS.md"), "utf8"), /default agent is `chief`/)
  const configured = await readFile(path.join(h.home, "opencode.jsonc"), "utf8")
  assert.match(configured, /"default_agent": "chief"/)
  assert.equal(configured.match(/"default_agent"/g).length, 1)
  assert.match(await readFile(path.join(h.home, "areas/billing.md"), "utf8"), /payments-api/)
  assert.match(await readFile(h.state("sessions", "_legacy-brief.md"), "utf8"), /^Done when:/m)
  const ignore = await readFile(path.join(h.home, ".gitignore"), "utf8")
  assert.match(ignore, /\.opencode\/node_modules\//)
  assert.match(ignore, /^\.chief\/$/m)
  assert.equal(ignore.split(/\r?\n/).filter((line) => line === ".chief/").length, 1)
  assert.equal(await exists(h.state("routing.jsonl")), false)
  assert.equal(await exists(h.state("context")), false)
  assert.equal(await exists(h.state("size")), false)
  assert.equal(await exists(h.state("complexity")), false)
  assert.doesNotMatch(await readFile(path.join(h.home, "AGENTS.md"), "utf8"), /routing\.jsonl/)
  const again = await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  assert.match(again.text, /Already present:/)
  assert.match(again.text, /Created: \(nothing new\)/)
  assert.equal((await readFile(path.join(h.home, "opencode.jsonc"), "utf8")).match(/"default_agent"/g).length, 1)
})

test("a second /chief-init creates only missing agent files", async () => {
  const h = await fullHost()
  await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  const chief = path.join(h.home, ".opencode/agents/chief.md")
  const scout = path.join(h.home, ".opencode/agents/scout.md")
  const customChief = "---\nmode: primary\n---\n\nCustom chief prompt.\n"
  await writeFile(chief, customChief)
  await rm(scout)
  const configPath = path.join(h.home, "opencode.jsonc")
  const config = (await readFile(configPath, "utf8")).replace('"default_agent": "chief"', '"default_agent": "planner"')
  await writeFile(configPath, config)
  const agentsPath = path.join(h.home, "AGENTS.md")
  const agents = (await readFile(agentsPath, "utf8")).replace(
    "## Chief of staff layout\n",
    "## Chief of staff layout\n\nKeep this custom line.\n",
  )
  await writeFile(agentsPath, agents)

  const again = await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  assert.equal(await readFile(chief, "utf8"), customChief)
  assert.match(await readFile(scout, "utf8"), /mode: subagent/)
  assert.match(again.text, /scout\.md/)
  assert.doesNotMatch(again.text, /Created:.*chief\.md/)
  assert.equal(await readFile(configPath, "utf8"), config)
  assert.equal(await readFile(agentsPath, "utf8"), agents)
  assert.equal(agents.split("## Chief of staff").length, 2)

  await writeFile(path.join(h.app, "AGENTS.md"), "# App\n\n## Chief of staff\n\nLeave this standing order.\n")
  await writeFile(path.join(h.app, "opencode.jsonc"), '{\n  "default_agent": "build"\n}\n')
  await mkdir(path.join(h.app, ".opencode/agents"), { recursive: true })
  const appChief = path.join(h.app, ".opencode/agents/chief.md")
  await writeFile(appChief, customChief)
  const there = await h.boot(h.app)
  await there.commands["chief-init"].execute({ sessionID: "app-again", prompt: { text: "--no-ask --permissions keep --scope local" } })
  const appAgents = await readFile(path.join(h.app, "AGENTS.md"), "utf8")
  assert.equal(appAgents, "# App\n\n## Chief of staff\n\nLeave this standing order.\n")
  assert.equal(appAgents.split("## Chief of staff\n").length, 2)
  assert.equal(await readFile(path.join(h.app, "opencode.jsonc"), "utf8"), '{\n  "default_agent": "build"\n}\n')
  assert.equal(await readFile(appChief, "utf8"), customChief)
  assert.match(await readFile(path.join(h.app, ".opencode/agents/worker.md"), "utf8"), /mode: all/)
  assert.equal(await exists(path.join(h.app, ".opencode/agents/reviewer.md")), true)
  assert.equal(await exists(path.join(h.app, ".opencode/agents/scout.md")), true)
})

test("/chief-init in a sub-repo sets the default agent and writes AGENTS.md there", async () => {
  const h = await fullHost()
  await writeFile(path.join(h.app, "AGENTS.md"), "# App\n\nKeep the invoices rounded.\n")
  const there = await h.boot(h.app)
  assert.equal(typeof there.commands["chief-init"].execute, "function")
  await there.commands["chief-init"].execute({ sessionID: "app", prompt: { text: "--no-ask --permissions keep --scope local" } })
  const msg = there.messages.at(-1)
  assert.match(msg.text, /running default agent is now chief/)
  assert.equal(h.world.defaultAgent, "chief")
  const agents = await readFile(path.join(h.app, "AGENTS.md"), "utf8")
  assert.match(agents, /Keep the invoices rounded/)
  assert.equal(agents.split("## Chief of staff\n").length, 2)
  assert.match(agents, new RegExp(h.home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(await readFile(path.join(h.app, "opencode.jsonc"), "utf8"), /"default_agent": "chief"/)
  assert.match(await readFile(path.join(h.app, ".opencode/agents/chief.md"), "utf8"), /mode: primary/)
  assert.equal(await exists(path.join(h.app, ".opencode/agents/worker.md")), true)
  assert.equal(await exists(path.join(h.home, ".opencode/agents/chief.md")), false)
  assert.equal(await readFile(path.join(h.home, "opencode.jsonc"), "utf8"), "{}\n")
  await there.commands["chief-init"].execute({ sessionID: "app", prompt: { text: "--no-ask --permissions keep --scope local" } })
  assert.equal((await readFile(path.join(h.app, "AGENTS.md"), "utf8")).split("## Chief of staff\n").length, 2)
  assert.equal((await readFile(path.join(h.app, "opencode.jsonc"), "utf8")).match(/"default_agent"/g).length, 1)

  const contractDir = path.join(h.home, "repos/contract")
  const contract = await h.boot(contractDir)
  await contract.commands["chief-init"].execute({ sessionID: "contract", prompt: { text: "--no-ask --permissions keep --scope local" } })
  const created = await readFile(path.join(contractDir, "AGENTS.md"), "utf8")
  assert.match(created, /## Chief of staff\n/)
  assert.match(created, /default agent is chief/)
  assert.match(await readFile(path.join(contractDir, "opencode.jsonc"), "utf8"), /"default_agent": "chief"/)
  assert.equal(await exists(path.join(contractDir, ".opencode/agents/reviewer.md")), true)
})

test("a flagged local install writes chief of staff in this repo", async () => {
  const h = await fullHost()
  const msg = await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  assert.match(msg.text, /Installed locally/)
  assert.match(msg.text, /\.opencode\/agents/)
  assert.match(await readFile(path.join(h.home, "opencode.jsonc"), "utf8"), /"default_agent": "chief"/)
  assert.match(await readFile(path.join(h.home, ".opencode/agents/chief.md"), "utf8"), /mode: primary/)
  for (const name of ["scout", "worker", "reviewer"])
    assert.equal(await exists(path.join(h.home, ".opencode/agents", `${name}.md`)), true)
  assert.equal(await exists(path.join(h.home, "AGENTS.md")), true)
})

test("/chief-init installs into the OpenCode user config when asked", async () => {
  const h = await fullHost()
  const dir = path.join(h.home, "user-config")
  const previous = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = dir
  try {
    const msg = await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope global")
    const root = path.join(dir, "opencode")
    assert.match(msg.text, new RegExp(`Installed globally in ${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
    assert.match(await readFile(path.join(root, "opencode.jsonc"), "utf8"), /"default_agent": "chief"/)
    assert.match(await readFile(path.join(root, "AGENTS.md"), "utf8"), /## Chief of staff\n/)
    assert.match(await readFile(path.join(root, "agents/chief.md"), "utf8"), /mode: primary/)
    assert.equal(await exists(path.join(root, "agents/scout.md")), true)
    assert.equal(await exists(path.join(root, "agents/worker.md")), true)
    assert.equal(await exists(path.join(root, "agents/reviewer.md")), true)
    assert.equal(await readFile(path.join(h.home, "opencode.jsonc"), "utf8"), "{}\n")
    assert.equal(await exists(path.join(h.home, "AGENTS.md")), false)
    assert.equal(await exists(path.join(h.home, ".opencode/agents/chief.md")), false)
    assert.equal(h.world.defaultAgent, "chief")
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
  }
})

test("/chief-init with no flags asks in chat and writes nothing", async () => {
  const h = await fullHost()
  const msg = await h.runCommand("chief-init")
  assert.match(msg.text, /Do not call the question tool/)
  assert.match(msg.text, /\/chief-init --no-ask --permissions keep --scope local/)
  assert.match(msg.text, /Nothing is written/)
  assert.equal(await exists(path.join(h.home, "AGENTS.md")), false)
  assert.equal(await readFile(path.join(h.home, "opencode.jsonc"), "utf8"), "{}\n")
  assert.equal(await exists(h.state("sessions", "_legacy-brief.md")), false)
  assert.equal(h.world.defaultAgent, undefined)
  assert.equal(await exists(path.join(h.home, ".opencode/agents/chief.md")), false)
})

test("/chief-init prefers an existing .opencode config and leaves a non-JSON config alone", async () => {
  const nested = await fullHost()
  await nested.put(".opencode/opencode.jsonc", "{\n  // kept\n  \"model\": \"provider/m\"\n}\n")
  await nested.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  const inner = await readFile(path.join(nested.home, ".opencode/opencode.jsonc"), "utf8")
  assert.match(inner, /"default_agent": "chief"/)
  assert.match(inner, /\/\/ kept/)
  assert.match(inner, /"model": "provider\/m"/)
  assert.equal(await readFile(path.join(nested.home, "opencode.jsonc"), "utf8"), "{}\n")

  const broken = await fullHost()
  await broken.put("opencode.jsonc", "not json\n")
  const msg = await broken.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  assert.match(msg.text, /not a JSON object/)
  assert.match(msg.text, /Chief of staff home initialised/)
  assert.match(await readFile(path.join(broken.home, "AGENTS.md"), "utf8"), /\.chief\//)
  assert.equal(await readFile(path.join(broken.home, "opencode.jsonc"), "utf8"), "not json\n")
  assert.equal(broken.world.defaultAgent, "chief")
})

test("repo_index lists areas, lists an area, and resolves a repo", async () => {
  const h = await fullHost()
  await h.put("AGENTS.md", `# Home\n\n## Areas\n\n- billing — see areas/billing.md\n`)
  await h.put(
    "areas/billing.md",
    areaMarkdown([
      { name: "app", path: "repos/app", clone: "file:///tmp/unused.git", notes: "read its AGENTS.md first" },
      { name: "contract", path: "repos/contract", clone: "https://example.com/contract.git" },
    ]),
  )
  assert.match(await h.index({}), /Areas:[\s\S]*billing\tareas\/billing\.md\t2 repo/)
  assert.match(await h.index({ area: "billing" }), /app\trepos\/app/)
  const one = await h.index({ repo: "app" })
  assert.match(one, /name: app/)
  assert.match(one, /clone: file:\/\/\/tmp\/unused\.git/)
  assert.match(one, /notes: read its AGENTS.md first/)
  await assert.rejects(h.index({ repo: "missing" }), /No pointer for "missing"/)
})

test("old area pointer lines are flagged until rewritten, with schema and before/after", async () => {
  const h = await fullHost()
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`)
  await h.put(
    "areas/billing.md",
    `# Billing\n\n- app — Application — repos/app — file:///tmp/x.git — read AGENTS.md\n`,
  )
  const listed = await h.index({})
  assert.match(listed, /Areas:[\s\S]*billing\tareas\/billing\.md\t0 repo/)
  assert.match(listed, /not in the structured front-matter format/)
  assert.match(listed, /Target schema:/)
  assert.match(listed, /Before \(old loose pointer lines\):/)
  assert.match(listed, /After:/)
  assert.match(listed, /repos:\n {2}- name: payments-api/)
  // Chief prompt is built at setup; reboot after writing the old file so the migration section is injected.
  const warned = await h.boot(h.home)
  assert.match(warned.agents.chief.system, /Area files needing reformat/)
  assert.match(warned.agents.chief.system, /areas\/billing\.md/)
  assert.match(warned.agents.chief.system, /Target schema:/)
  await ready(h, "T-1")
  assert.match(await h.status({}), /not in the structured front-matter format/)

  await h.put(
    "areas/billing.md",
    areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/x.git", branch: "main" }]),
  )
  assert.doesNotMatch(await h.index({}), /not in the structured front-matter format/)
  assert.match(await h.index({ repo: "app" }), /branch: main/)
  const fixed = await h.boot(h.home)
  assert.doesNotMatch(fixed.agents.chief.system, /Area files needing reformat/)
})

test("task_worktree clones a missing repo from its area pointer only", async () => {
  const h = await fullHost()
  const bare = path.join(h.home, "remotes/newsvc.git")
  await mkdir(path.dirname(bare), { recursive: true })
  git(h.home, "init", "--bare", "-q", bare)
  // Seed the bare remote from the existing app repo
  git(h.app, "remote", "add", "bare", bare)
  git(h.app, "push", "-q", "bare", "main:main")
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`)
  await h.put(
    "areas/billing.md",
    areaMarkdown([{ name: "newsvc", path: "repos/newsvc", clone: bare, branch: "main" }]),
  )
  assert.equal(await exists(path.join(h.home, "repos/newsvc")), false)
  assert.match(await h.worktree({ task: "T-9", repo: "newsvc" }), /Cloned newsvc from its area pointer/)
  assert.equal(git(path.join(h.home, "repos/newsvc"), "rev-parse", "--is-inside-work-tree"), "true")
  assert.match(git(path.join(h.home, "repos/newsvc.wt/T-9"), "rev-parse", "--abbrev-ref", "HEAD"), /task\/T-9/)
  // No pointer: refuse rather than take an arbitrary URL
  await assert.rejects(h.worktree({ task: "T-10", repo: "ghost" }), /no clone URL in an area file/)
  // cloneMissing off: still refuses without a local clone
  const off = await fullHost({ cloneMissing: false })
  await off.put("areas/x.md", areaMarkdown([{ name: "ghost", path: "repos/ghost", clone: bare }]))
  await assert.rejects(off.worktree({ task: "T-11", repo: "ghost" }), /Clone it under/)
})

test("task_status groups by area when area files exist", async () => {
  const h = await fullHost()
  await ready(h, "T-1")
  await ready(h, "T-2")
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`)
  await h.put("areas/billing.md", areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/x.git" }]))
  const out = await h.status({})
  assert.match(out, /# billing/)
  assert.match(out, /Grouped by area/)
  assert.match(out, /T-1\t/)
})

test("the built-in worktree tool is refused in the home repo", async () => {
  const h = await fullHost()
  await assert.rejects(h.use(h.at, "chief", "opencode_worktree_create", {}), /makes a worktree of the home repo itself\. For a sub-repo, call task_worktree/)
  const there = await h.boot(await ready(h))
  await h.use(there, "anyone", "opencode_worktree_create", {})
  const off = await fullHost({ worktrees: false })
  await off.use(off.at, "chief", "opencode_worktree_create", {})
})

async function withOrigin(dir) {
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, "README.md"), "x\n")
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "user.email", "test@example.com")
  git(dir, "config", "user.name", "Test")
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "initial")
  const bare = `${dir}.git`
  git(path.dirname(bare), "init", "--bare", "-q", "-b", "main", path.basename(bare))
  git(dir, "remote", "add", "origin", bare)
  git(dir, "push", "-q", "-u", "origin", "HEAD:main")
  git(dir, "remote", "set-head", "origin", "main")
  return bare
}

test("narration names the bound worktree and does not warn when the session directory stays the home repo", async () => {
  const h = await fullHost()
  await ready(h)
  h.world.stickToHome = true
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  const child = await h.start(sent)
  await h.idle(h.at, child)
  const result = { content: "done", metadata: {} }
  await h.at.hooks["execute.after"]({
    tool: "subagent", status: "completed", id: "c1", sessionID: "chief", agent: "chief", messageID: "m1", input: sent, result,
  })
  assert.match(result.content, /Bound T-1 to repos\/app\.wt\/T-1/)
  assert.doesNotMatch(result.content, /Moved |mismatch|not the worktree on its task/)
  assert.equal(await exists(h.state("routing.jsonl")), false)
  assert.equal(h.world.sessions[child], path.join(h.home, "repos/app.wt/T-1"))
})

test("a failed fetch is reported and does not branch from the local checkout", async () => {
  const h = await fullHost()
  git(h.app, "remote", "set-url", "origin", path.join(h.home, "remotes", "missing.git"))
  await assert.rejects(
    h.worktree({ task: "T-7", repo: "app" }),
    /Could not fetch origin[\s\S]*not taken from the local checkout/,
  )
  assert.equal(await exists(path.join(h.home, "repos/app.wt/T-7")), false)
})

test("task_status uses the stored base, not a stale local main", async () => {
  const h = await fullHost()
  for (let i = 0; i < 4; i++) {
    await writeFile(path.join(h.app, `extra-${i}.txt`), "x\n")
    git(h.app, "add", "-A")
    git(h.app, "commit", "-q", "-m", `extra ${i}`)
  }
  git(h.app, "push", "-q", "origin", "main")
  git(h.app, "reset", "--hard", "HEAD~4")
  await h.worktree({ task: "T-1", repo: "app" })
  const worktree = path.join(h.home, "repos/app.wt/T-1")
  assert.match(await h.status({ task: "T-1" }), /T-1\t-\tqueued\t-\t-\t-\tapp\ttask\/T-1\tclean\tahead=0\tbehind=0/)
  assert.match(await h.status({ task: "T-1", base: "main" }), /ahead=4/)
  await writeFile(path.join(worktree, "mine.txt"), "x\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "task")
  assert.match(await h.status({ task: "T-1" }), /ahead=1/)
  const row = (await taskRows(openStore(h.home, h.stateDir))).find((item) => item.task === "T-1")
  assert.equal(row?.ahead, "1")
  assert.equal(row?.base, "origin/main")
  const recorded = await h.taskFile("T-1")
  await taskRows(openStore(h.home, h.stateDir))
  assert.equal(await h.taskFile("T-1"), recorded)
})

test("subRepoRoot accepts more than one folder", async () => {
  const stamp = `side-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const h = await fullHost({ subRepoRoot: ["repos", `../${stamp}`] })
  const root = path.resolve(h.home, `../${stamp}`)
  const dir = path.join(root, "svc")
  try {
    await withOrigin(dir)
    const made = path.join(root, "svc.wt/T-1")
    assert.match(await h.worktree({ task: "T-1", repo: "svc" }), new RegExp(made.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    assert.equal(git(made, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1")
    const there = await h.boot(made)
    assert.deepEqual(Object.keys(there.tools), h.toolNames)
    assert.ok(there.tools.task_pr)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("an area pointer may name a clone outside the sub-repo root", async () => {
  const h = await fullHost()
  const dir = path.join(path.dirname(h.home), `kanzi-${path.basename(h.home)}`)
  try {
    const bare = await withOrigin(dir)
    await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n")
    await h.put("areas/billing.md", areaMarkdown([{ name: "kanzi", path: dir, clone: bare }]))
    const made = path.join(h.home, "repos", `${path.basename(dir)}.wt`, "T-1")
    assert.match(await h.worktree({ task: "T-1", repo: "kanzi" }), /Started from origin\/main/)
    assert.equal(git(made, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1")
    assert.equal(await exists(dir), true)
    assert.equal(path.dirname(dir), path.dirname(h.home))
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(`${dir}.git`, { recursive: true, force: true })
  }
})

test("branchTemplate sets the worktree branch", async () => {
  const h = await fullHost({ branchTemplate: "feat/{wi}-{task}" })
  await h.worktree({ task: "T-12", repo: "app" })
  assert.equal(git(path.join(h.home, "repos/app.wt/T-12"), "rev-parse", "--abbrev-ref", "HEAD"), "feat/12-T-12")
  await h.worktree({ task: "T-13", repo: "app", branch: "hotfix/by-hand" })
  assert.equal(git(path.join(h.home, "repos/app.wt/T-13"), "rev-parse", "--abbrev-ref", "HEAD"), "hotfix/by-hand")
})

test("per-repo settings.branchTemplate overrides the plugin option", async () => {
  const h = await fullHost({ branchTemplate: "feat/{wi}-{task}" })
  await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n")
  await h.put(
    "areas/billing.md",
    areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/app.git", branchTemplate: "topic/{task}" }]),
  )
  await h.worktree({ task: "T-20", repo: "app" })
  assert.equal(git(path.join(h.home, "repos/app.wt/T-20"), "rev-parse", "--abbrev-ref", "HEAD"), "topic/T-20")
})

test("/chief-init leaves an existing wiki and existing area files alone", async () => {
  const h = await fullHost({ wikiPath: "docs/wiki" })
  await rm(path.join(h.home, "wiki"), { recursive: true, force: true })
  await h.put("docs/wiki/index.md", "# Existing wiki\n")
  await h.put("areas/platform.md", areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/app.git" }], { title: "Platform" }))
  const msg = await h.runCommand("chief-init", "chief", "--no-ask --permissions keep --scope local")
  assert.match(msg.text, /Already present:/)
  assert.match(await readFile(h.state("sessions", "_legacy-brief.md"), "utf8"), /^Done when:/m)
  assert.equal(await exists(path.join(h.home, "wiki")), false)
  assert.equal(await exists(path.join(h.home, "areas/billing.md")), false)
  assert.match(await readFile(path.join(h.home, "docs/wiki/index.md"), "utf8"), /Existing wiki/)
  assert.equal(h.agents.chief.permissions.some((rule) => rule.resource === "docs/wiki/**" && rule.effect === "allow"), true)
  assert.equal(h.agents.chief.permissions.some((rule) => rule.resource === "areas/**" && rule.effect === "allow"), true)
})

test("with worktrees off nothing is moved, and briefs still apply", async () => {
  const h = await fullHost({ worktrees: false })
  await h.size({ task: "T-1", paths: [h.invoice] })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /No brief for T-1/)
  await h.brief("T-1")
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.doesNotMatch(sent.prompt, /Worktree:/)
  const child = await h.start(sent)
  assert.equal(h.world.sessions[child], undefined)
  await h.use(h.at, child, "edit", {})
  await h.idle(h.at, child)
  assert.match(await h.taskFile("T-1"), /status: running/)
  assert.doesNotMatch(await h.taskFile("T-1"), /^worktree:/m)
  assert.equal(await exists(h.state("routing.jsonl")), false)
})

async function markDone(h, task = "T-1") {
  const text = await h.taskFile(task)
  const next = text.replace(/^status: .+$/m, "status: done")
  await writeFile(await h.located("tasks", `${task}.md`), next)
}

async function finishReady(h, task = "T-1") {
  await upsertTask(openStore(h.home, h.stateDir), task, {
    review: "finished",
    findings: "none",
    verify: "pass",
  })
}

test("task_close folds into the wiki, deletes artefacts, and drops the task from status and the board", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.putState("reports/T-1.md", "status: done\nRounded the invoice total.\n")
  await markDone(h)
  await finishReady(h)
  assert.match(await h.removeWorktree({ task: "T-1" }), /removed/)
  assert.equal(await exists(worktree), false)
  assert.match(
    await h.close({ task: "T-1", outcome: "Shipped the rounding fix" }),
    /Closed T-1[\s\S]*Wiki: - T-1 — Shipped the rounding fix\. Done when: npm test[\s\S]*Deleted:.*briefs\/T-1\.md/,
  )
  const wiki = await readFile(path.join(h.home, "wiki/closed-tasks.md"), "utf8")
  assert.match(wiki, /^# Closed tasks/m)
  assert.match(wiki, /- T-1 — Shipped the rounding fix\. Done when: npm test/)
  assert.equal(await exists(await h.located("briefs/T-1.md")), false)
  assert.equal(await exists(await h.located("reports/T-1.md")), false)
  assert.equal(await exists(await h.located("tasks/T-1.md")), false)
  assert.equal(await exists(await h.located("worktrees/T-1.json")), false)
  assert.match(await h.status({}), /No tasks recorded/)
  assert.deepEqual(await taskRows(openStore(h.home, h.stateDir)), [])
})

test("task_close refuses before gates pass and refuses a dirty or unmerged worktree", async () => {
  const h = await fullHost()
  await ready(h)
  await h.stakes({ task: "T-1", stakes: "low" })
  await assert.rejects(h.close({ task: "T-1" }), /is queued, not done/)
  await markDone(h)
  await finishReady(h)
  await writeFile(path.join(h.home, "repos/app.wt/T-1", "scratch.txt"), "x")
  await assert.rejects(h.close({ task: "T-1" }), /uncommitted changes[\s\S]*does not remove a dirty worktree/)
  await rm(path.join(h.home, "repos/app.wt/T-1", "scratch.txt"))
  await writeFile(path.join(h.home, "repos/app.wt/T-1", "new.ts"), "x")
  git(path.join(h.home, "repos/app.wt/T-1"), "add", "-A")
  git(path.join(h.home, "repos/app.wt/T-1"), "commit", "-q", "-m", "work")
  await assert.rejects(h.close({ task: "T-1" }), /is not merged[\s\S]*stays open until the branch is merged[\s\S]*does not remove an unmerged worktree/)
  assert.equal(await exists(await h.located("tasks/T-1.md")), true)
  assert.equal(await exists(await h.located("briefs/T-1.md")), true)

  const high = await fullHost()
  await high.size({ task: "T-2", paths: [high.invoice] })
  await high.rate({ task: "T-2", files: [high.invoice], cause_known: true, design_choice: true })
  await high.brief("T-2")
  await high.worktree({ task: "T-2", repo: "app" })
  await high.putState("reports/T-2.md", "status: done\n")
  await markDone(high, "T-2")
  await assert.rejects(high.close({ task: "T-2" }), /profile routing requires a finished review/)
  const reviewTree = path.join(high.home, "repos/app.wt/T-2")
  const review = await high.start(await high.delegate("reviewer", "[review] T-2"))
  await high.idle(await high.boot(reviewTree), review)
  const afterReview = await high.taskFile("T-2")
  assert.match(afterReview, /review: finished/)
  assert.match(afterReview, /findings: pending/)
  assert.match(afterReview, /status: done/)
  await assert.rejects(high.close({ task: "T-2" }), /Findings for T-2 are still pending/)
  await high.findings({ task: "T-2", findings: "none" })
  await assert.rejects(high.close({ task: "T-2" }), /needs a passing task_verify/)
  await high.brief("T-2", "# T-2\nGoal: x\nScope: x\nDone when: `node -e \"process.exit(0)\"`\n")
  assert.match(await high.verify({ task: "T-2" }), /^Verify: pass/)
  await high.removeWorktree({ task: "T-2" })
  assert.match(await high.close({ task: "T-2", outcome: "Approved" }), /Closed T-2/)
})

test("task_close treats a squash-merged branch as merged when the clean worktree matches the base", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  await h.put("repos/app.wt/T-1/new.ts", "export const n = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "work")
  git(h.app, "checkout", "-q", "main")
  git(h.app, "merge", "--squash", "task/T-1")
  git(h.app, "commit", "-q", "-m", "squash the task")
  git(h.app, "push", "-q", "origin", "main")
  const merged = git(h.app, "branch", "--merged")
    .split("\n")
    .map((line) => line.replace(/^[*+]?\s+/, "").trim())
  assert.equal(merged.includes("task/T-1"), false)
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), git(h.app, "rev-parse", "origin/main^{tree}"))
  await h.putState("reports/T-1.md", "status: done\nSquash landed.\n")
  await markDone(h)
  await finishReady(h)
  assert.match(await h.close({ task: "T-1", outcome: "Squash landed" }), /Closed T-1[\s\S]*deleted the merged branch task\/T-1/)
  assert.equal(await exists(worktree), false)
  assert.equal(git(h.app, "branch", "--list", "task/T-1"), "")

  const later = await fullHost()
  const laterTree = await ready(later)
  await later.put("repos/app.wt/T-1/new.ts", "export const n = 1\n")
  git(laterTree, "add", "-A")
  git(laterTree, "commit", "-q", "-m", "work")
  git(later.app, "checkout", "-q", "main")
  git(later.app, "merge", "--squash", "task/T-1")
  git(later.app, "commit", "-q", "-m", "squash the task")
  await later.put("repos/app/later.ts", "export const later = true\n")
  git(later.app, "add", "-A")
  git(later.app, "commit", "-q", "-m", "main moved on")
  git(later.app, "push", "-q", "origin", "main")
  await later.putState("reports/T-1.md", "status: done\nSquash landed earlier.\n")
  await markDone(later)
  await finishReady(later)
  assert.match(await later.close({ task: "T-1", outcome: "Squash still on main" }), /Closed T-1/)
  assert.equal(await exists(laterTree), false)

  const open = await fullHost()
  const openTree = await ready(open)
  await open.put("repos/app.wt/T-1/new.ts", "export const n = 2\n")
  git(openTree, "add", "-A")
  git(openTree, "commit", "-q", "-m", "unmerged work")
  await open.putState("reports/T-1.md", "status: done\nNot merged.\n")
  await markDone(open)
  await finishReady(open)
  await assert.rejects(open.close({ task: "T-1" }), /is not merged[\s\S]*does not remove an unmerged worktree/)
  assert.equal(await exists(openTree), true)
})

test("task_close force-abandons a non-done task and respects wikiPath for custom-agent work", async () => {
  const h = await fullHost({
    wikiPath: "docs/wiki",
    delegate: { "[pr]": { agent: "pr", work: true } },
  })
  await rm(path.join(h.home, "wiki"), { recursive: true, force: true })
  await h.put("docs/wiki/index.md", "# Wiki\n")
  await ready(h)
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.putState("reports/T-1.md", "status: blocked\nWaiting on review of the PR agent change.\n")
  await h.removeWorktree({ task: "T-1" })
  // task_worktree_remove marks the task done; put it back to blocked to exercise force-abandon.
  // Force still needs a finished review and settled findings under profile routing.
  await finishReady(h)
  const blocked = (await h.taskFile("T-1")).replace(/^status: .+$/m, "status: blocked")
  await writeFile(await h.located("tasks/T-1.md"), blocked)
  await assert.rejects(h.close({ task: "T-1" }), /is blocked, not done/)
  assert.match(await h.taskFile("T-1"), /stakes: high/)
  assert.match(
    await h.close({ task: "T-1", force: true, outcome: "Abandoned the PR agent attempt" }),
    /Closed T-1[\s\S]*Wiki: - T-1 — Abandoned the PR agent attempt\. Done when: npm test/,
  )
  assert.match(
    await readFile(path.join(h.home, "docs/wiki/closed-tasks.md"), "utf8"),
    /Abandoned the PR agent attempt\. Done when: npm test/,
  )
  assert.equal(await exists(path.join(h.home, "wiki/closed-tasks.md")), false)
  assert.equal(await exists(await h.located("tasks/T-1.md")), false)
  assert.equal(await exists(await h.located("briefs/T-1.md")), false)
  assert.equal(await exists(await h.located("reports/T-1.md")), false)
  assert.match(h.agents.chief.system, /docs\/wiki\/closed-tasks\.md/)
})

test("/chief-close asks for the task and runs the same close", async () => {
  const h = await fullHost()
  await ready(h)
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.putState("reports/T-1.md", "status: done\nAll checks green.\n")
  await markDone(h)
  await finishReady(h)
  await h.removeWorktree({ task: "T-1" })
  h.world.formAnswer = { task: "T-1", outcome: "Merged", force: "no" }
  const msg = await h.runCommand("chief-close")
  // Immediate "Asking…" reply, then the close result (delivery forwarded on both).
  assert.match(msg.text, /Closed T-1/)
  assert.match(msg.text, /Wiki: - T-1 — Merged\. Done when: npm test/)
  assert.equal(await exists(await h.located("tasks/T-1.md")), false)
  assert.equal(h.world.lastForm.title, "Close a chief of staff task")
  const taskField = h.world.lastForm.fields.find((field) => field.key === "task")
  assert.ok(taskField.options?.some((option) => option.value === "T-1"))
  assert.ok(h.messages.some((entry) => /Asking which task to close/.test(entry.text)))
})

test("/chief-close <task> closes without a form when the prompt carries the id", async () => {
  const h = await fullHost()
  await ready(h)
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.putState("reports/T-1.md", "status: done\nAll checks green.\n")
  await markDone(h)
  await finishReady(h)
  await h.removeWorktree({ task: "T-1" })
  const msg = await h.runCommand("chief-close", "chief", "T-1 Merged")
  assert.match(msg.text, /Closed T-1/)
  assert.equal(h.world.lastForm, undefined)
})

test("task_close with closeWikiLine false skips the wiki and still deletes artefacts", async () => {
  const h = await fullHost({ closeWikiLine: false })
  await ready(h)
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.putState("reports/T-1.md", "status: done\nRounded the invoice total.\n")
  await markDone(h)
  await finishReady(h)
  await h.removeWorktree({ task: "T-1" })
  const out = await h.close({ task: "T-1", outcome: "Shipped the rounding fix" })
  assert.match(out, /Closed T-1/)
  assert.match(out, /closeWikiLine is off; skipped the wiki line/)
  assert.doesNotMatch(out, /Wiki:/)
  assert.equal(await exists(path.join(h.home, "wiki/closed-tasks.md")), false)
  assert.equal(await exists(await h.located("briefs/T-1.md")), false)
  assert.equal(await exists(await h.located("reports/T-1.md")), false)
  assert.equal(await exists(await h.located("tasks/T-1.md")), false)
  assert.equal(await exists(await h.located("worktrees/T-1.json")), false)
  assert.match(h.agents.chief.system, /closeWikiLine.*skips the wiki line|With `closeWikiLine` off/)
  assert.match(h.tools.task_close.description, /skip the wiki line/)
})
