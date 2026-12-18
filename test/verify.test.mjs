import path from "node:path"
import { writeFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { commandsFromDoneWhen, ranNoChecks } from "../src/tools/verify.ts"
import { runTaskPr } from "../src/tools/pr.ts"
import { fullHost } from "./harness.mjs"


test("commandsFromDoneWhen prefers backticks then splits", () => {
  assert.deepEqual(commandsFromDoneWhen("Done when: `npm test` and `npm run lint`\n"), ["npm test", "npm run lint"])
  assert.deepEqual(commandsFromDoneWhen("Done when: npm test && npm run lint\n"), ["npm test", "npm run lint"])
  assert.deepEqual(commandsFromDoneWhen("Problem: x\n"), [])
})

test("task_verify runs Done when in the worktree and gates close until it passes", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.doc("T-1", "# T-1\nProblem: x\nDone when: `node -e \"process.exit(1)\"`\n")
  await h.worktree({ task: "T-1", repo: "app" })
  assert.match(await h.verify({ task: "T-1" }), /^Verify: fail/)
  assert.match(await h.taskFile("T-1"), /^verify: fail$/m)

  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done", verify: "fail", review: "finished", findings: "none" })
  await assert.rejects(h.close({ task: "T-1" }), /needs a passing task_verify/)

  await h.doc("T-1", "# T-1\nProblem: x\nDone when: `node -e \"process.exit(0)\"`\n")
  assert.match(await h.verify({ task: "T-1" }), /^Verify: pass/)
  assert.match(await h.taskFile("T-1"), /^verify: pass$/m)
  assert.match(await h.removeWorktree({ task: "T-1" }), /removed/)
  assert.match(await h.close({ task: "T-1", outcome: "Verified" }), /^Closed T-1/)
})

test("task_verify refuses a missing worktree", async () => {
  const h = await fullHost()
  await h.doc("T-9", "# T-9\nDone when: `node -e \"process.exit(0)\"`\n")
  await assert.rejects(h.verify({ task: "T-9" }), /No worktree on disk/)
})

test("ranNoChecks matches a runner that skipped the suite", () => {
  assert.equal(ranNoChecks("No unit-test-relevant changes; nothing to run"), true)
  assert.equal(ranNoChecks("nothing to run"), true)
  assert.equal(ranNoChecks("ok 12 tests"), false)
  assert.equal(ranNoChecks(""), false)
})

test("task_verify does not record a pass when the command ran no checks", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.doc(
    "T-skip",
    '# T-skip\nProblem: x\nSolution: x\nDone when: `node -e "console.log(\'No unit-test-relevant changes; nothing to run\')"`\n',
  )
  await h.worktree({ task: "T-skip", repo: "app" })
  await assert.rejects(h.verify({ task: "T-skip" }), /ran no checks/)
  assert.doesNotMatch(await h.taskFile("T-skip"), /^verify: pass$/m)
})

test("task_verify still records a pass when a real command exits 0", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.doc("T-ok", '# T-ok\nProblem: x\nSolution: x\nDone when: `node -e "process.exit(0)"`\n')
  await h.worktree({ task: "T-ok", repo: "app" })
  assert.match(await h.verify({ task: "T-ok" }), /^Verify: pass/)
  assert.match(await h.taskFile("T-ok"), /^verify: pass$/m)
})

async function reuseHost(name) {
  const { mkdtemp, readFile, writeFile } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { execFileSync } = await import("node:child_process")
  const { loadTask } = await import("../src/store/tasks.ts")
  const dir = await mkdtemp(path.join(tmpdir(), "verify-reuse-"))
  const counter = path.join(dir, "count")
  await writeFile(counter, "")
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  const script = path.join(dir, "inc.cjs")
  await writeFile(script, `require("fs").appendFileSync(${JSON.stringify(counter)}, "x")\n`)
  const command = `node ${script}`
  await h.doc(name, `# ${name}\nProblem: x\nSolution: x\nDone when: \`${command}\`\n`)
  await h.worktree({ task: name, repo: "app" })
  const store = openStore(h.home, h.stateDir)
  const cwd = (await loadTask(store, name)).worktree
  const runs = async () => (await readFile(counter, "utf8")).length
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" })
  return { h, store, cwd, runs, git, loadTask, name }
}

test("task_verify reuses a pass while the worktree is unchanged", async () => {
  const { h, store, runs, name, loadTask } = await reuseHost("T-reuse")
  assert.match(await h.verify({ task: name }), /^Verify: pass \(1 check\)/)
  assert.equal(await runs(), 1)
  await upsertTask(store, name, { profileAdvanced: true })
  const before = (await loadTask(store, name)).verifyDetail
  assert.match(await h.verify({ task: name }), /^Verify: pass \(reused from .*; worktree unchanged since\)/)
  assert.equal(await runs(), 1)
  const after = await loadTask(store, name)
  assert.equal(after.verifyDetail, before)
  assert.equal(after.profileAdvanced, true)
  assert.match(await h.verify({ task: name, fresh: true }), /^Verify: pass \(1 check\)/)
  assert.equal(await runs(), 2)
  assert.ok(!(await loadTask(store, name)).profileAdvanced)
})

test("task_verify re-runs after a tracked edit, an untracked file or a commit", async () => {
  const { h, cwd, runs, git, name } = await reuseHost("T-change")
  await h.verify({ task: name })
  await writeFile(path.join(cwd, "README.md"), "edited\n")
  assert.match(await h.verify({ task: name }), /^Verify: pass \(1 check\)/)
  assert.equal(await runs(), 2)
  await writeFile(path.join(cwd, "new-file.txt"), "a")
  await h.verify({ task: name })
  assert.equal(await runs(), 3)
  await writeFile(path.join(cwd, "new-file.txt"), "b")
  await h.verify({ task: name })
  assert.equal(await runs(), 4)
  await h.verify({ task: name })
  assert.equal(await runs(), 4)
  git("add", "-A")
  git("-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-q", "-m", "more")
  await h.verify({ task: name })
  assert.equal(await runs(), 5)
})

test("task_verify re-runs after a fail and when the commands change", async () => {
  const { h, store, runs, name } = await reuseHost("T-failed")
  await h.verify({ task: name })
  await upsertTask(store, name, { verify: "fail" })
  await h.verify({ task: name })
  assert.equal(await runs(), 2)
  await h.doc(name, `# ${name}\nProblem: x\nSolution: x\nDone when: \`node -e "process.exit(0)"\`\n`)
  await h.verify({ task: name })
  assert.equal(await runs(), 2)
  assert.match(await h.taskFile(name), /^verify: pass$/m)
})

test("task_verify runs normally when the worktree cannot be fingerprinted", async () => {
  const { h, cwd, runs, name } = await reuseHost("T-nogit")
  await h.verify({ task: name })
  const { rm } = await import("node:fs/promises")
  await rm(path.join(cwd, ".git"), { force: true, recursive: true })
  await h.verify({ task: name })
  assert.equal(await runs(), 2)
})

test("task_pr refuses a pass when the worktree changed since task_verify", async () => {
  const { h, store, cwd, name } = await reuseHost("T-prgate")
  await h.verify({ task: name })
  await upsertTask(store, name, { status: "done", review: "finished", findings: "none", reviewStandards: "finished", reviewSpec: "finished" })
  await writeFile(path.join(cwd, "late.txt"), "x")
  await assert.rejects(runTaskPr(h.cfg ?? {}, store, { task: name, dryRun: true }), /Worktree changed since the last passing task_verify/)
})
