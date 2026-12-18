// Workflow resilience after a merged PR: close, blockers, worktree removal, review freshness,
// gate errors, agent checks, re-review context, friction log, and a new session after close.
import assert from "node:assert/strict"
import { access, chmod, mkdir, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { openStore } from "../src/store/paths.ts"
import { frontierRefusal, listTasks, dependencyIndex } from "../src/store/tasks.ts"
import { listTaskHistory } from "../src/store/history.ts"
import { closeTask, formatClose } from "../src/tools/close.ts"
import { runTaskPr } from "../src/tools/pr.ts"
import { implementationRevision } from "../src/store/revision.ts"
import { removeWithRetry, isLeftover } from "../src/store/worktrees.ts"
import { recordFriction, listFriction } from "../src/store/friction.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { fullHost, git } from "./harness.mjs"

const exists = (p) => access(p).then(() => true, () => false)
const merged = async () => ({ kind: "merged" })
const open = async () => ({ kind: "open" })

async function ready(h, task = "T-1") {
  await h.doc(task)
  await h.worktree({ task, repo: "app" })
  const worktree = path.join(h.home, "worktrees/app", task)
  await h.put(`worktrees/app/${task}/${task}.ts`, "export const n = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "work")
  return worktree
}

const store = (h) => openStore(h.home, h.stateDir)
const closeWith = (h, lookupPr, input) => closeTask(resolveConfig({}), store(h), input, { lookupPr })

// A: merged PR closes completed even with stale state.
test("A: task_close closes a merged-PR task as completed despite stale review, findings and verify", async () => {
  const h = await fullHost()
  await ready(h)
  await upsertTask(store(h), "T-1", {
    status: "in-review", reviewStale: true, review: undefined, findings: "pending", verify: "fail",
    prUrl: "https://github.com/org/app/pull/7", prNumber: 7,
  })
  const result = await closeWith(h, merged, { task: "T-1" })
  assert.match(formatClose(result), /Closed T-1/)
  assert.match(formatClose(result), /pull request is merged/)
  const [record] = await listTaskHistory(store(h), "T-1")
  assert.equal(record.terminal, "completed")
  assert.equal(record.prMerged, true)
})

test("A: without a merged PR every gate still applies", async () => {
  const h = await fullHost()
  await ready(h)
  await upsertTask(store(h), "T-1", { status: "in-review", reviewStale: true, prUrl: "https://github.com/org/app/pull/7", prNumber: 7 })
  await assert.rejects(closeWith(h, open, { task: "T-1" }), /stale review/)
  await upsertTask(store(h), "T-1", { prUrl: undefined, prNumber: undefined })
  await assert.rejects(closeWith(h, merged, { task: "T-1" }), /stale review/)
  // force does not turn a close into a completed one
  await assert.rejects(closeWith(h, merged, { task: "T-1", force: true, terminal: "completed" }), /Use completed without force/)
})

// B: blockers and the blockedBy edit.
test("B: a blocker closed completed, or superseded with a merged PR, unblocks its dependents; unmerged superseded does not", async () => {
  const h = await fullHost()
  await ready(h, "T-1")
  await h.doc("T-2")
  await h.doc("T-3")
  await upsertTask(store(h), "T-1", { status: "running", prUrl: "https://github.com/org/app/pull/7", prNumber: 7 })
  await upsertTask(store(h), "T-2", { blockedBy: ["T-1"] })
  assert.match(await frontierRefusal(store(h), "T-2"), /waiting on T-1/)
  await closeWith(h, merged, { task: "T-1", terminal: "superseded", force: true })
  assert.equal(await frontierRefusal(store(h), "T-2"), undefined)

  // Superseded without a merged PR keeps blocking.
  await h.doc("T-4")
  await h.doc("T-5")
  await upsertTask(store(h), "T-4", { status: "running", prUrl: "https://github.com/org/app/pull/8", prNumber: 8 })
  await upsertTask(store(h), "T-5", { blockedBy: ["T-4"] })
  await closeWith(h, open, { task: "T-4", terminal: "superseded", force: true })
  assert.match(await frontierRefusal(store(h), "T-5"), /T-4 \(superseded\)/)
  const deps = await dependencyIndex(store(h), await listTasks(store(h)))
  assert.equal(deps.describe(await h.getTask("T-5"))[0].state, "superseded")
})

test("B: task_status edits an open task's blockedBy, and clears it with an empty list", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.doc("T-2")
  await h.doc("T-3")
  await upsertTask(store(h), "T-3", { blockedBy: ["T-1"] })
  const out = await h.status({ task: "T-3", blockedBy: ["T-2"] })
  assert.match(out, /T-3: blockedBy T-1 -> T-2/)
  assert.deepEqual((await h.getTask("T-3")).blockedBy, ["T-2"])
  await assert.rejects(h.status({ task: "T-2", blockedBy: ["T-3"] }), /cycle/)
  await assert.rejects(h.status({ blockedBy: ["T-1"] }), /needs task/)
  await assert.rejects(h.status({ task: "T-3", blockedBy: ["nope-missing"] }), /no task record/)
  await h.status({ task: "T-3", blockedBy: [] })
  assert.equal((await h.getTask("T-3")).blockedBy, undefined)
  // old calls keep working
  assert.match(await h.status({ task: "T-3" }), /T-3/)
})

// C: worktree removal.
test("C: a permission failure runs chmod -R u+w, retries once and succeeds", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const locked = path.join(worktree, "bin/k8s")
  await mkdir(locked, { recursive: true })
  await writeFile(path.join(locked, "etcd"), "x")
  await chmod(path.join(locked, "etcd"), 0o400)
  await chmod(locked, 0o500)
  const record = await h.getWorktree("T-1")
  let calls = 0
  await removeWithRetry(record, async () => {
    calls++
    if (calls === 1) throw new Error(`git worktree remove failed: error: failed to delete '${path.join(locked, "etcd")}': Permission denied`)
  })
  assert.equal(calls, 2)
  assert.notEqual((await stat(locked)).mode & 0o200, 0)
})

test("C: when removal still fails the worktree stays registered and the error names the path and files", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const record = await h.getWorktree("T-1")
  let calls = 0
  await assert.rejects(
    removeWithRetry(record, async () => {
      calls++
      throw new Error(`error: failed to delete '${worktree}/bin/k8s/etcd': Permission denied`)
    }),
    (error) => {
      assert.match(error.message, new RegExp(worktree.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      assert.match(error.message, /Failing files: .*bin\/k8s\/etcd/)
      assert.match(error.message, /still registered/)
      return true
    },
  )
  assert.equal(calls, 2)
  assert.match(git(h.app, "worktree", "list"), /T-1/)
  assert.equal(await exists(worktree), true)
})

test("C: task_close removes a worktree with read-only committed files", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  await mkdir(path.join(worktree, "bin/k8s"), { recursive: true })
  await writeFile(path.join(worktree, "bin/k8s/etcd"), "x")
  await chmod(path.join(worktree, "bin/k8s/etcd"), 0o755)
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "binaries")
  await chmod(path.join(worktree, "bin/k8s/etcd"), 0o555)
  await chmod(path.join(worktree, "bin/k8s"), 0o555)
  await upsertTask(store(h), "T-1", { status: "done", prUrl: "https://github.com/org/app/pull/7", prNumber: 7 })
  await closeWith(h, merged, { task: "T-1" })
  assert.equal(await exists(worktree), false)
})

test("C: a folder git no longer lists is removed on a merged close instead of blocking it", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  await upsertTask(store(h), "T-1", { status: "done", prUrl: "https://github.com/org/app/pull/7", prNumber: 7 })
  // Committed read-only files: the leftover folder is clean, so it may be removed.
  await mkdir(path.join(worktree, "bin/k8s"), { recursive: true })
  await writeFile(path.join(worktree, "bin/k8s/etcd"), "x")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "binaries")
  await rm(path.join(h.app, ".git/worktrees/T-1"), { recursive: true, force: true })
  await chmod(path.join(worktree, "bin/k8s/etcd"), 0o400)
  await chmod(path.join(worktree, "bin/k8s"), 0o500)
  assert.equal(await isLeftover(await h.getWorktree("T-1")), true)
  const result = await closeWith(h, merged, { task: "T-1" })
  assert.match(formatClose(result), /leftover folder/)
  assert.equal(await exists(worktree), false)
})

// D: freshness and idempotent submit.
test("D: a worktree recreated on the same branch at the reviewed commit keeps the review fresh", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const revision = await implementationRevision(store(h), worktree)
  await upsertTask(store(h), "T-1", {
    status: "done", review: "finished", reviewRevision: revision, standardsRevision: revision, specRevision: revision,
    reviewStandards: "passed", reviewSpec: "passed", findings: "none",
  })
  git(h.app, "worktree", "remove", "--force", worktree)
  assert.equal((await h.getTask("T-1")).reviewStale, undefined)
  git(h.app, "worktree", "add", worktree, "task/T-1")
  assert.equal((await h.getTask("T-1")).reviewStale, undefined)
  assert.equal((await h.getTask("T-1")).reviewStandards, "passed")
})

test("D: a new commit on the branch still makes the review stale when the worktree is gone", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const revision = await implementationRevision(store(h), worktree)
  await upsertTask(store(h), "T-1", { status: "done", review: "finished", reviewRevision: revision, standardsRevision: revision, reviewStandards: "passed", reviewSpec: "passed" })
  await h.put("worktrees/app/T-1/more.ts", "export const m = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "more")
  git(h.app, "worktree", "remove", "--force", worktree)
  assert.equal((await h.getTask("T-1")).reviewStale, true)
})

test("D: a repeat task_submit for the same commit and status is accepted; a different status conflicts", async () => {
  const h = await fullHost()
  await ready(h)
  const child = await h.start(await h.delegate("worker", "[impl] T-1 x"))
  await h.submit(child, "T-1", "done", { summary: "First." })
  const again = await h.submit(child, "T-1", "done", { summary: "Second wording.", evidence: ["more"] })
  assert.match(again.content, /Already submitted .*same commit and status/)
  await assert.rejects(h.submit(child, "T-1", "blocked"), /Conflicting result.*done.*blocked/)
})

// E: actionable gate errors and batch resolution.
const findings = [
  { id: "r1:1", severity: "mandatory", category: "bug", location: "a.ts:1", description: "d1", resolution: "open", axis: "standards" },
  { id: "r1:2", severity: "advisory", category: "style", location: "b.ts:2", description: "d2", resolution: "open", axis: "spec" },
  { id: "r1:3", severity: "mandatory", category: "bug", location: "c.ts:3", description: "d3", resolution: "open", axis: "spec" },
]

test("E: task_close, task_pr and the repair delegation list each open finding with the exact task_findings call", async () => {
  const h = await fullHost()
  await ready(h)
  await upsertTask(store(h), "T-1", {
    status: "done", review: "finished", reviewStandards: "passed", reviewSpec: "passed", verify: "pass",
    findings: "confirmed", reviewFindings: findings,
  })
  const expectCall = (message) => {
    assert.match(message, /r1:1 \[standards, mandatory\] a\.ts:1/)
    assert.match(message, /r1:3 \[spec, mandatory\] c\.ts:3/)
    assert.match(message, /task_findings \{"task":"T-1","findingId":"r1:1","resolution":"fixed"\}/)
    assert.match(message, /"findingIds":\["r1:1","r1:2","r1:3"\]/)
    return true
  }
  await assert.rejects(closeWith(h, open, { task: "T-1" }), (error) => expectCall(error.message))
  await assert.rejects(runTaskPr(resolveConfig({}), store(h), { task: "T-1" }), (error) => expectCall(error.message))
  await upsertTask(store(h), "T-1", { findings: "pending", status: "in-review" })
  await assert.rejects(
    h.delegate("worker", "[impl] T-1 fix"),
    (error) => {
      assert.match(error.message, /unconfirmed/)
      assert.match(error.message, /task_findings \{"task":"T-1","findings":"confirmed"/)
      assert.match(error.message, /r1:1 \[standards, mandatory\]/)
      return true
    },
  )
})

test("E: task_findings resolves several findings in one call and stays compatible with findingId", async () => {
  const h = await fullHost()
  await ready(h)
  await upsertTask(store(h), "T-1", { status: "in-review", review: "finished", reviewStandards: "passed", reviewSpec: "passed", findings: "confirmed", reviewFindings: findings })
  await h.findings({ task: "T-1", findingId: "r1:1", resolution: "fixed" })
  assert.equal((await h.getTask("T-1")).reviewFindings[0].resolution, "fixed")
  await h.findings({ task: "T-1", severity: "advisory", resolution: "exception", reason: "accepted" })
  const afterAdvisory = (await h.getTask("T-1")).reviewFindings
  assert.deepEqual(afterAdvisory.map((f) => f.resolution), ["fixed", "exception", "open"])
  await h.findings({ task: "T-1", findingIds: ["r1:3", "r1:2"], resolution: "fixed" })
  assert.deepEqual((await h.getTask("T-1")).reviewFindings.map((f) => f.resolution), ["fixed", "fixed", "fixed"])
  await assert.rejects(h.findings({ task: "T-1", findingIds: ["nope"], resolution: "fixed" }), /Unknown finding: nope/)
  await assert.rejects(h.findings({ task: "T-1", findingIds: ["r1:1"], severity: "advisory", findingId: "r1:1", resolution: "fixed" }), /not both/)
  await assert.rejects(h.findings({ task: "T-1", severity: "advisory", resolution: "exception" }), /requires a reason/)
})

// F: missing agent ids.
test("F: /chief-init reports every routed or allowlisted agent id that does not exist", async () => {
  const h = await fullHost({ listedAgents: ["worker"], agents: { allow: ["azdo", "docs"], map: { wiki: { agent: "wiki-writer", work: false } } } })
  const message = await h.runCommand("chief-init")
  assert.match(message.text, /Warning: Allowlisted agent "azdo" is not in the agent list/)
  assert.match(message.text, /Warning: Allowlisted agent "docs" is not in the agent list/)
  assert.match(message.text, /Warning: Mapped agent "wiki-writer" is not in the agent list/)
  const fine = await fullHost({ listedAgents: ["azdo"], agents: { allow: ["azdo"] } })
  assert.doesNotMatch((await fine.runCommand("chief-init")).text, /not in the agent list/)
})

// G: re-review context.
test("G: a repeat review delegation carries the commit range since the last review and the open findings", async () => {
  const h = await fullHost()
  const worktree = await ready(h)
  const reviewed = git(worktree, "rev-parse", "HEAD")
  await h.put("worktrees/app/T-1/next.ts", "export const next = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "address review")
  const head = git(worktree, "rev-parse", "HEAD")
  await upsertTask(store(h), "T-1", {
    status: "in-review", standardsRevision: `${reviewed}:abc`, specRevision: `${reviewed}:abc`, reviewFindings: findings,
  })
  const sent = await h.delegate("reviewer", "[review/standards] T-1")
  assert.match(sent.prompt, /Prior review/)
  assert.ok(sent.prompt.includes(reviewed.slice(0, 12)))
  assert.ok(sent.prompt.includes(head.slice(0, 12)))
  assert.match(sent.prompt, /address review/)
  assert.match(sent.prompt, /r1:1 \[standards, mandatory\] a\.ts:1/)
})

test("G: a first review has no prior-review note", async () => {
  const h = await fullHost()
  await ready(h)
  const sent = await h.delegate("reviewer", "[review/standards] T-1")
  assert.doesNotMatch(sent.prompt, /Prior review/)
})

// H: friction log.
test("H: refusals and failures are recorded on the session and listed at session_close as retro candidates", async () => {
  const h = await fullHost()
  const sessionID = "ses_f1"
  await h.tools.session_start.execute({}, { sessionID })
  await h.tools.task_open.execute({ title: "Friction", doneWhen: "`npm test`", ac: "WHEN x the system SHALL y" }, { sessionID })
  const task = (await listTasks(store(h)))[0].task
  await assert.rejects(h.tools.task_close.execute({ task }, { sessionID }), /not done/)
  await assert.rejects(h.tools.task_close.execute({ task }, { sessionID }), /not done/)
  const recorded = await listFriction(store(h), [sessionID])
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].count, 2)
  const closed = await h.tools.session_close.execute({ force: true }, { sessionID })
  assert.match(closed.content, /Retro candidates/)
  assert.match(closed.content, /task_close .* \(refusal, x2\): .*not done/)
})

test("H: recordFriction never throws", async () => {
  const h = await fullHost()
  await recordFriction(store(h), { session: "", tool: "x", message: "y" })
  await recordFriction(store(h), { session: "s", tool: "x", message: "" })
  assert.deepEqual(await listFriction(store(h), ["s"]), [])
})

// I: a new session for a chat whose session closed.
test("I: session_start creates a new session for a chat whose bound session is closed", async () => {
  const h = await fullHost()
  const sessionID = "ses_closed1"
  await h.tools.session_start.execute({ slug: "first-run" }, { sessionID })
  await h.tools.session_close.execute({}, { sessionID })
  const again = await h.tools.session_start.execute({ slug: "second-run" }, { sessionID })
  assert.match(again.content, /Created session second-run/)
  const plain = await h.tools.session_start.execute({}, { sessionID })
  assert.match(plain.content, /second-run/)
  const opened = await h.tools.task_open.execute({ title: "After close", doneWhen: "`npm test`", ac: "WHEN x the system SHALL y" }, { sessionID })
  assert.match(opened.content, /on session second-run/)
})

test("I: without a slug the closed session's chat gets a fresh key and the old session stays closed", async () => {
  const h = await fullHost()
  const sessionID = "ses_closed2"
  await h.tools.session_start.execute({}, { sessionID })
  await h.tools.session_close.execute({}, { sessionID })
  const again = await h.tools.session_start.execute({}, { sessionID })
  assert.match(again.content, /Created session ses_closed2-2/)
  const { findSessionDoc } = await import("../src/store/sessions.ts")
  assert.equal((await findSessionDoc(store(h), "ses_closed2")).session, "ses_closed2-2")
  assert.equal((await findSessionDoc(store(h), "ses_closed2-2")).status, "open")
})
