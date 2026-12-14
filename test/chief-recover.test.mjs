import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { closeTask } from "../src/application/close.ts"
import { independentStores } from "./harness.mjs"
import plugin from "../src/index.ts"
import { exists, openStore } from "../src/store/paths.ts"
import { recoverProject } from "../src/store/recover.ts"
import { reconcileProject } from "../src/store/reconcile.ts"
import { runSessionKey } from "../src/store/runs.ts"
import { taskGeneration, listTaskHistory } from "../src/store/history.ts"
import { entryFromTask, renderDecisionLine, renderSessionBrief } from "../src/store/session-codec.ts"
import { loadTask } from "../src/store/tasks.ts"
import { renderTask, taskSnapshot } from "../src/store/task-codec.ts"
import { chiefRecover, RECOVER_USAGE } from "../src/tools/recover.ts"
import { plantBriefFile, plantTaskFile, plantWorktreeFile, reportPath, taskPath, unboundReport, worktreePath } from "./folder-fixture.mjs"

const when = "`npm test`"
const ac = "The task ships."
const cfg = { closeWikiLine: false, reviewAxes: false, seams: false, frontier: false }
const REFUSED = `${RECOVER_USAGE}\nPass an action and an optional task id. Flags are refused, and this command has not changed files.`

test("a consistent project recovers nothing and writes nothing", async () => {
  const { left: store } = await independentStores()
  const before = await snapshot(store.home)
  const text = await chiefRecover(cfg, store, "  \n")
  assert.match(text, /^Nothing to recover\./)
  assert.match(text, /Worktree\n- No worktree to reassociate\./)
  assert.match(text, /Closure\n- No interrupted close to resume\./)
  assert.match(text, /Dependency\n- No dependency to reconcile\./)
  assert.match(text, /Checklist\n- No checklist to rebuild\./)
  assert.match(text, /Orphan\n- No orphaned record to resolve\./)
  assert.match(text, /Project is consistent\.$/)
  assert.deepEqual(await snapshot(store.home), before)
  await assertIdempotent(store)
})

test("checklist rebuild keeps the brief and is idempotent", async () => {
  const { left: store } = await independentStores()
  const session = "ses_invoice"
  const task = await putTask(store, { task: "invoice", title: "Real title", briefSession: session, status: "queued" })
  const drifted = entryFromTask(task, true)
  drifted.title = "Drifted title"
  const rendered = renderSessionBrief({
    session,
    sessions: [session],
    title: "Invoice",
    status: "open",
    updated: "2026-01-01T00:00:00.000Z",
    goal: "Ship the invoice.",
    decisions: [{ n: 1, question: "Keep the ledger", answer: "Yes", date: "2026-01-01" }],
    tasks: [drifted, { id: "ghost", title: "Ghost", open: true }, { id: "old-task", title: "Old", open: false, status: "done" }],
    body: "",
  })
  await plantBriefFile(store, session, `${rendered}\n## Notes\n\nHand-written note.\n`, ["invoice"])
  const taskBefore = await readFile(await taskPath(store, "invoice"))
  const text = await chiefRecover(cfg, store, "rebuild-checklist")
  const brief = await readFile(store.file("sessions", session, "brief.md"), "utf8")
  assert.match(text, /Rebuilt the checklist for ses_invoice from the task records\. Goal, scope, and decisions were left in place\./)
  assert.match(brief, /Goal: Ship the invoice\./)
  assert.match(brief, new RegExp(renderDecisionLine({ n: 1, question: "Keep the ledger", answer: "Yes", date: "2026-01-01" })))
  assert.match(brief, /Hand-written note\./)
  assert.match(brief, /Real title/)
  assert.doesNotMatch(brief, /Drifted title/)
  assert.doesNotMatch(brief, /ghost/)
  assert.match(brief, /- \[x\] `old-task` — Old/)
  assert.deepEqual(await readFile(await taskPath(store, "invoice")), taskBefore)
  const settled = await snapshot(store.home)
  await assertIdempotent(store)
  assert.deepEqual(await snapshot(store.home), settled)
})

test("closure resume finishes the journal, keeps a refusal, and keeps other files", async () => {
  const { left: store } = await independentStores()
  const session = "ses_close"
  const halted = await putTask(store, {
    task: "halted", title: "Halted", status: "queued", review: "finished", briefSession: session,
  })
  const stuck = await putTask(store, {
    task: "stuck", title: "Stuck", status: "running", review: "finished", briefSession: session,
  })
  await writeBrief(store, session, [halted, stuck], "Finish the close.")
  const haltedKey = await taskGeneration(store, "halted")
  const stuckKey = await taskGeneration(store, "stuck")
  await store.save("closures", "halted", {
    key: haltedKey.key, stage: "validated", terminal: "cancelled", force: true, outcome: "Stopped",
  })
  await store.save("closures", "stuck", {
    key: stuckKey.key, stage: "archive", terminal: "completed", force: false,
  })
  await store.save("closures", "cleanup-me", { key: "gone", stage: "checklist", terminal: "completed", force: false })
  await mkdir(path.dirname(unboundReport(store, "stray.md")), { recursive: true })
  await writeFile(unboundReport(store, "stray.md"), "keep this report\n")
  const stuckBefore = await readFile(await taskPath(store, "stuck"))
  const journalBefore = await readFile(store.file("closures", "stuck.json"))
  const reportBefore = await readFile(unboundReport(store, "stray.md"))
  const notesBefore = await readFile(store.file("sessions", session, "brief.md"), "utf8")
  assert.match(notesBefore, /Goal: Finish the close\./)
  const text = await chiefRecover(cfg, store)
  const brief = await readFile(store.file("sessions", session, "brief.md"), "utf8")
  assert.match(text, /Resumed the close for halted\./)
  assert.match(text, /Left the close for stuck\./)
  assert.match(text, /not done/)
  assert.match(text, /Resumed the close for cleanup-me\./)
  assert.match(text, /Left the report/)
  assert.match(brief, /Goal: Finish the close\./)
  assert.match(brief, /Hand-written note\./)
  assert.match(brief, /- \[x\] `halted`/)
  assert.match(brief, /- \[ \] `stuck`/)
  await assert.rejects(readFile(await taskPath(store, "halted")), { code: "ENOENT" })
  assert.deepEqual(await readFile(await taskPath(store, "stuck")), stuckBefore)
  assert.deepEqual(await readFile(store.file("closures", "stuck.json")), journalBefore)
  assert.deepEqual(await readFile(unboundReport(store, "stray.md")), reportBefore)
  assert.deepEqual((await listTaskHistory(store, "halted")).map((record) => [record.terminal, record.outcome]), [["cancelled", "Stopped"]])
  const cleanup = await store.load("closures", "cleanup-me")
  assert.equal(cleanup.stage, "cleanup")
  const settled = await snapshot(store.home)
  await assertIdempotent(store)
  assert.deepEqual(await snapshot(store.home), settled)
  assert.deepEqual(await readFile(unboundReport(store, "stray.md")), reportBefore)
})

test("a held task lock is not resumed", async () => {
  const { left: store } = await independentStores()
  const task = await putTask(store, { task: "halted", title: "Halted", status: "running", review: "finished" })
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", { key, stage: "wiki", terminal: "cancelled", force: true })
  await mkdir(store.file("locks"), { recursive: true })
  await mkdir(store.file("locks", "halted"))
  const before = await snapshot(store.home)
  const text = await chiefRecover(cfg, store, "closure halted")
  assert.match(text, /No interrupted close to resume for halted\./)
  assert.deepEqual(await snapshot(store.home), before)
  assert.equal(await exists(await taskPath(store, task.task)), true)
})

test("a misnamed worktree is not moved while an interrupted close owns the task", async () => {
  const { left: store } = await independentStores()
  const session = "ses_owned"
  const halted = await putTask(store, {
    task: "halted", title: "Halted", status: "queued", review: "finished", briefSession: session,
  })
  await writeBrief(store, session, [halted], "Finish the close.")
  const tree = await keep(store, "owned")
  const named = record("halted", tree, "cos/owned")
  await plantWorktreeFile(store, "other-owned", named)
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", {
    key, stage: "validated", terminal: "cancelled", force: true, outcome: "Stopped",
  })
  const recordBefore = await readFile(await worktreePath(store, "other-owned"))
  const text = await chiefRecover(cfg, store)
  assert.match(text, /An interrupted close still owns it, so the record was not moved/)
  assert.match(text, /Resumed the close for halted/)
  assert.deepEqual(await readFile(await worktreePath(store, "other-owned")), recordBefore)
  assert.equal(await exists(await worktreePath(store, "halted")), false)
  assert.equal(await readFile(path.join(tree, "KEEP.txt"), "utf8"), "keep\n")
  await assert.rejects(readFile(await taskPath(store, "halted")), { code: "ENOENT" })
  const again = await chiefRecover(cfg, store)
  assert.match(again, /has no task file, so the record was not moved/)
  assert.deepEqual(await readFile(await worktreePath(store, "other-owned")), recordBefore)
  assert.equal(await readFile(path.join(tree, "KEEP.txt"), "utf8"), "keep\n")
  await assertIdempotent(store)
})

test("worktree reassociation keeps directories and is idempotent", async () => {
  const { left: store } = await independentStores()
  const live = await keep(store, "point-live")
  const missing = path.join(store.home, "trees", "point-missing")
  await putTask(store, { task: "point-me", title: "Point", worktree: missing, branch: "cos/point", repo: "demo" })
  await plantWorktreeFile(store, "point-me", record("point-me", live, "cos/point"))
  const adopt = await keep(store, "adopt-me")
  await putTask(store, { task: "adopt-me", title: "Adopt", worktree: adopt, branch: "cos/adopt", repo: "demo" })
  const bothA = await keep(store, "both-a")
  const bothB = await keep(store, "both-b")
  await putTask(store, { task: "both-keep", title: "Both", worktree: bothA, branch: "cos/both", repo: "demo" })
  await plantWorktreeFile(store, "both-keep", record("both-keep", bothB, "cos/both"))
  const renamed = await keep(store, "rename-me")
  await putTask(store, { task: "rename-me", title: "Rename", worktree: renamed, branch: "cos/rename", repo: "demo" })
  await plantWorktreeFile(store, "other-name", record("rename-me", renamed, "cos/rename"))
  const shared = await keep(store, "shared")
  await putTask(store, { task: "share-a", title: "Share A", worktree: shared, branch: "cos/share", repo: "demo" })
  await putTask(store, { task: "share-b", title: "Share B", worktree: shared, branch: "cos/share", repo: "demo" })
  await plantWorktreeFile(store, "share-a", record("share-a", shared, "cos/share"))
  await plantWorktreeFile(store, "share-b", record("share-b", shared, "cos/share"))
  const clearPath = path.join(store.home, "trees", "clear-missing")
  await putTask(store, { task: "clear-me", title: "Clear", worktree: clearPath, branch: "cos/clear", repo: "demo" })
  const branched = await keep(store, "branch-me")
  await putTask(store, { task: "branch-me", title: "Branch", worktree: branched, branch: "cos/task-branch", repo: "demo" })
  await plantWorktreeFile(store, "branch-me", record("branch-me", branched, "cos/record-branch"))
  const bothBefore = await readFile(await taskPath(store, "both-keep"))
  const branchTask = await readFile(await taskPath(store, "branch-me"))
  const branchRecord = await readFile(await worktreePath(store, "branch-me"))
  const shareA = await readFile(await worktreePath(store, "share-a"))
  const shareB = await readFile(await worktreePath(store, "share-b"))
  const text = await chiefRecover(cfg, store, "worktree")
  assert.match(text, new RegExp(`Pointed point-me at ${escapeReg(live)}`))
  assert.match(text, /Recorded the existing worktree .* for adopt-me as adopted/)
  assert.match(text, /Both directories were kept/)
  assert.match(text, /Moved the worktree record from other-name to rename-me/)
  assert.match(text, /Left the shared worktree/)
  assert.match(text, /Cleared the missing worktree path/)
  assert.match(text, /The checkout was not changed/)
  assert.equal(await readFile(path.join(live, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await readFile(path.join(adopt, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await readFile(path.join(bothA, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await readFile(path.join(bothB, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await readFile(path.join(renamed, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await readFile(path.join(shared, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await readFile(path.join(branched, "KEEP.txt"), "utf8"), "keep\n")
  assert.equal(await exists(missing), false)
  assert.equal(await exists(clearPath), false)
  const pointed = await loadTask(store, "point-me")
  assert.equal(pointed.worktree, live)
  assert.match(await readFile(await taskPath(store, "point-me"), "utf8"), /Keep this note\./)
  const adopted = JSON.parse(await readFile(await worktreePath(store, "adopt-me"), "utf8"))
  assert.equal(adopted.created, false)
  assert.equal(adopted.path, adopt)
  assert.deepEqual(await readFile(await taskPath(store, "both-keep")), bothBefore)
  assert.deepEqual(await readFile(await taskPath(store, "branch-me")), branchTask)
  assert.deepEqual(await readFile(await worktreePath(store, "branch-me")), branchRecord)
  assert.deepEqual(await readFile(await worktreePath(store, "share-a")), shareA)
  assert.deepEqual(await readFile(await worktreePath(store, "share-b")), shareB)
  await assert.rejects(readFile(await worktreePath(store, "other-name")), { code: "ENOENT" })
  const renamedRecord = JSON.parse(await readFile(await worktreePath(store, "rename-me"), "utf8"))
  assert.equal(renamedRecord.path, renamed)
  const cleared = await readFile(await taskPath(store, "clear-me"), "utf8")
  assert.match(cleared, /Keep this note\./)
  assert.match(cleared, /branch: cos\/clear/)
  assert.doesNotMatch(cleared, /^worktree:/m)
  const settled = await snapshot(store.home)
  await assertIdempotent(store, { action: "worktree" })
  assert.deepEqual(await snapshot(store.home), settled)
})

test("dependency reconciliation drops a completed cross-brief edge and keeps the rest", async () => {
  const { left: store } = await independentStores()
  const briefA = "ses_a"
  const briefB = "ses_b"
  const left = await putTask(store, { task: "left", title: "Left", briefSession: briefA, blockedBy: ["right"] })
  const right = await putTask(store, { task: "right", title: "Right", briefSession: briefA, blockedBy: ["left"] })
  const done = await putTask(store, { task: "done-there", title: "Done there", briefSession: briefB, status: "done" })
  const still = await putTask(store, { task: "still-there", title: "Still", briefSession: briefB, status: "queued" })
  await putTask(store, { task: "waiter", title: "Waiter", briefSession: briefA, blockedBy: ["done-there", "missing-one"] })
  await putTask(store, { task: "holds", title: "Holds", briefSession: briefA, blockedBy: ["still-there"] })
  await putTask(store, { task: "legacy", title: "Legacy", briefSession: briefA, blockedBy: ["gone-task"] })
  await putTask(store, { task: "stuck-edge", title: "Stuck", briefSession: briefA, blockedBy: ["archived-bad"] })
  await store.save("history", "hist-abandoned", {
    task: "archived-bad", title: "Archived", briefSession: briefA, terminal: "abandoned",
    closedAt: "2026-01-02T00:00:00.000Z", revision: "abc",
  })
  await writeBrief(store, briefA, [left, right], "Ship the invoice.")
  const leftBefore = await readFile(await taskPath(store, "left"))
  const rightBefore = await readFile(await taskPath(store, "right"))
  const doneBefore = await readFile(await taskPath(store, "done-there"))
  const stillBefore = await readFile(await taskPath(store, "still-there"))
  const holdsBefore = await readFile(await taskPath(store, "holds"))
  const legacyBefore = await readFile(await taskPath(store, "legacy"))
  const stuckBefore = await readFile(await taskPath(store, "stuck-edge"))
  const archiveBefore = await readFile(store.file("history", "hist-abandoned.json"))
  const text = await chiefRecover(cfg, store, "dependency")
  assert.match(text, /Left the blockedBy cycle on left/)
  assert.match(text, /Left the blockedBy cycle on right/)
  assert.match(text, /Dropped blockedBy done-there on waiter/)
  assert.match(text, /Left waiter blocked by missing-one/)
  assert.match(text, /Left holds blocked by still-there/)
  assert.match(text, /still queued/)
  assert.match(text, /Left legacy blocked by gone-task/)
  assert.match(text, /Left stuck-edge blocked by archived-bad, which was abandoned/)
  const waiter = await loadTask(store, "waiter")
  assert.deepEqual(waiter.blockedBy, ["missing-one"])
  assert.match(await readFile(await taskPath(store, "waiter"), "utf8"), /Keep this note\./)
  const brief = await readFile(store.file("sessions", briefA, "brief.md"), "utf8")
  assert.match(brief, /Goal: Ship the invoice\./)
  assert.match(brief, /Hand-written note\./)
  assert.deepEqual(await readFile(await taskPath(store, "left")), leftBefore)
  assert.deepEqual(await readFile(await taskPath(store, "right")), rightBefore)
  assert.deepEqual(await readFile(await taskPath(store, "done-there")), doneBefore)
  assert.deepEqual(await readFile(await taskPath(store, "still-there")), stillBefore)
  assert.deepEqual(await readFile(await taskPath(store, "holds")), holdsBefore)
  assert.deepEqual(await readFile(await taskPath(store, "legacy")), legacyBefore)
  assert.deepEqual(await readFile(await taskPath(store, "stuck-edge")), stuckBefore)
  assert.deepEqual(await readFile(store.file("history", "hist-abandoned.json")), archiveBefore)
  const settled = await snapshot(store.home)
  await assertIdempotent(store, { action: "dependency" })
  assert.deepEqual(await snapshot(store.home), settled)
})

test("orphan resolution removes pointers and keeps the work", async () => {
  const { left: store } = await independentStores()
  await putTask(store, { task: "live-task", title: "Live" })
  await putTask(store, { task: "reported", title: "Reported", status: "running" })
  await putTask(store, { task: "unbound", title: "Unbound", briefSession: "ses_missing" })
  await mkdir(store.file("history"), { recursive: true })
  await writeFile(store.file("history", "broken.json"), "{")
  await mkdir(store.file("runs"), { recursive: true })
  await writeFile(store.file("runs", "cos-broken.json"), "{")
  await mkdir(path.dirname(unboundReport(store, "stray.md")), { recursive: true })
  await writeFile(unboundReport(store, "stray.md"), "keep this report\n")
  await store.save("runs", "cos-orphan", { runId: "cos-orphan", label: "impl", agent: "worker" })
  await store.save("runs", "cos-linked", {
    runId: "cos-linked", task: "live-task", child: "child-1", label: "impl", agent: "worker",
  })
  await store.save("runs", "cos-report", {
    runId: "cos-report", task: "reported", label: "impl", agent: "worker",
    finishedAt: "2026-01-01T00:00:00.000Z", reportWritten: true,
    report: await reportPath(store, "reported"),
  })
  const dangling = runSessionKey("nobody")
  await store.save("run-sessions", dangling, { ref: "cos-missing" })
  const missingTree = path.join(store.home, "trees", "ghost-tree")
  await plantWorktreeFile(store, "ghost-tree", record("ghost-tree", missingTree, "cos/ghost"))
  const kept = await keep(store, "kept-tree")
  await plantWorktreeFile(store, "kept-tree", record("kept-tree", kept, "cos/kept"))
  await store.save("closures", "old-close", { key: "k", stage: "validated", terminal: "completed", force: false })
  await store.save("closures", "odd-close", { key: "k", stage: "sideways" })
  const reportBefore = await readFile(unboundReport(store, "stray.md"))
  const historyBefore = await readFile(store.file("history", "broken.json"))
  const brokenRun = await readFile(store.file("runs", "cos-broken.json"))
  const linked = await readFile(store.file("runs", "cos-linked.json"))
  const claimed = await readFile(store.file("runs", "cos-report.json"))
  const keptRecord = await readFile(await worktreePath(store, "kept-tree"))
  const odd = await readFile(store.file("closures", "odd-close.json"))
  const unbound = await readFile(await taskPath(store, "unbound"))
  const text = await chiefRecover(cfg, store, "orphan")
  assert.match(text, /Removed orphaned run cos-orphan/)
  assert.match(text, /Left the run record\. The file could not be read, so it was not removed\./)
  assert.match(text, /Left the task record\. The file could not be read, so it was not removed\./)
  assert.match(text, /Restored the session index for run cos-linked/)
  assert.match(text, /Left the report for reported/)
  assert.match(text, new RegExp(`Removed orphaned session index ${dangling}`))
  assert.match(text, /Removed the worktree record for ghost-tree/)
  assert.match(text, /The directory and its record were kept/)
  assert.match(text, /Removed the closure journal for old-close at validated/)
  assert.match(text, /stage was not recognised/)
  assert.match(text, /Left brief_session on unbound/)
  assert.equal(await exists(store.file("runs", "cos-orphan.json")), false)
  assert.equal(await exists(await worktreePath(store, "ghost-tree")), false)
  assert.equal(await exists(store.file("closures", "old-close.json")), false)
  assert.equal(await exists(missingTree), false)
  assert.equal(await exists(await reportPath(store, "reported")), false)
  const index = await store.load("run-sessions", runSessionKey("child-1"))
  assert.equal(index.ref, "cos-linked")
  assert.deepEqual(await readFile(unboundReport(store, "stray.md")), reportBefore)
  assert.deepEqual(await readFile(store.file("history", "broken.json")), historyBefore)
  assert.deepEqual(await readFile(store.file("runs", "cos-broken.json")), brokenRun)
  assert.deepEqual(await readFile(store.file("runs", "cos-linked.json")), linked)
  assert.deepEqual(await readFile(store.file("runs", "cos-report.json")), claimed)
  assert.deepEqual(await readFile(await worktreePath(store, "kept-tree")), keptRecord)
  assert.equal(await readFile(path.join(kept, "KEEP.txt"), "utf8"), "keep\n")
  assert.deepEqual(await readFile(store.file("closures", "odd-close.json")), odd)
  assert.deepEqual(await readFile(await taskPath(store, "unbound")), unbound)
  const settled = await snapshot(store.home)
  await assertIdempotent(store, { action: "orphan" })
  assert.deepEqual(await snapshot(store.home), settled)
})

test("a targeted checklist rebuild does not resume a close", async () => {
  const { left: store } = await independentStores()
  const session = "ses_one"
  const task = await putTask(store, { task: "invoice", title: "Real title", briefSession: session })
  const halted = await putTask(store, {
    task: "halted", title: "Halted", status: "queued", review: "finished", briefSession: session,
  })
  const drifted = entryFromTask(task, true)
  drifted.title = "Drifted title"
  await writeBrief(store, session, [drifted, halted])
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", { key, stage: "wiki", terminal: "cancelled", force: true })
  const journal = await readFile(store.file("closures", "halted.json"))
  const report = await recoverProject(store, { action: "checklist" }, () => {
    throw new Error("close called")
  })
  assert.equal(report.changes.every((item) => item.action === "rebuild-checklist"), true)
  assert.match(report.changes.map((item) => item.summary).join("\n"), /Rebuilt the checklist/)
  assert.deepEqual(await readFile(store.file("closures", "halted.json")), journal)
  assert.equal(await exists(await taskPath(store, "halted")), true)
})

test("/chief-recover replies, refuses flags, and leaves doctor and resume read-only", async () => {
  const { home, commands, synthetics } = await boot()
  const store = openStore(home)
  const session = "ses_cmd"
  const halted = await putTask(store, {
    task: "halted", title: "Halted", status: "queued", review: "finished", briefSession: session,
  })
  await writeBrief(store, session, [halted])
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", { key, stage: "validated", terminal: "cancelled", force: true, outcome: "Stopped" })
  const before = await snapshot(home)
  await commands["chief-recover"].execute({ sessionID: "chief", prompt: { text: "--fix" }, delivery: "queue" })
  assert.equal(synthetics.at(-1).text, REFUSED)
  await commands["chief-doctor"].execute({ sessionID: "chief", prompt: { text: "--fix" }, delivery: "steer" })
  await commands["chief-resume"].execute({ sessionID: "chief", prompt: { text: "--fix" }, delivery: "steer" })
  await commands["chief"].execute({ sessionID: "chief", prompt: { text: "recover" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /Unknown \/chief subcommand/)
  assert.deepEqual(await snapshot(home), before)

  await commands["chief-recover"].execute({ sessionID: "chief", prompt: { text: "closure" }, delivery: "steer" })
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).description, synthetics.at(-1).text)
  assert.match(synthetics.at(-1).text, /Resumed the close for halted\./)
  await assert.rejects(readFile(await taskPath(store, "halted")), { code: "ENOENT" })
  const brief = await readFile(store.file("sessions", session, "brief.md"), "utf8")
  assert.match(brief, /Goal: Ship the invoice\./)
  assert.match(brief, /Hand-written note\./)
  const settled = await snapshot(home)
  await commands["chief-recover"].execute({ sessionID: "chief", prompt: { text: "   " }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /Nothing to recover|already settled|No interrupted close/)
  assert.equal((await reconcileProject(store)).findings.some((finding) => finding.remedy === "resume-closure"), false)
  assert.deepEqual(await snapshot(home), settled)
  await commands["chief-doctor"].execute({ sessionID: "chief", prompt: { text: "--fix" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /does not change files/)
  assert.deepEqual(await snapshot(home), settled)
})

async function assertIdempotent(store, request = {}) {
  const again = await recoverProject(store, request, (task) => closeTask(cfg, store, { task }))
  assert.equal(again.changes.some((item) => item.outcome === "applied"), false, again.changes.map((item) => item.summary).join("\n"))
}

async function putTask(store, fields) {
  const file = taskSnapshot({
    status: "queued",
    updated: "2026-01-01T00:00:00.000Z",
    body: `# ${fields.task}\n\nKeep this note.\n`,
    doneWhen: when,
    ac,
    ...fields,
  })
  await plantTaskFile(store, file, renderTask(file))
  return taskSnapshot(file)
}

async function writeBrief(store, session, tasks, goal = "Ship the invoice.") {
  const rendered = renderSessionBrief({
    session,
    sessions: [session],
    title: session,
    status: "open",
    updated: "2026-01-01T00:00:00.000Z",
    goal,
    decisions: [{ n: 1, question: "Keep the ledger", answer: "Yes", date: "2026-01-01" }],
    tasks: tasks.map((task) => task.id ? task : entryFromTask(task, true)),
    body: "",
  })
  await plantBriefFile(store, session, `${rendered}\n## Notes\n\nHand-written note.\n`, tasks.map((task) => task.task ?? task.id).filter(Boolean))
}

function record(task, tree, branch) {
  return { task, repo: "demo", path: tree, branch, created: true, at: "2026-01-01T00:00:00.000Z" }
}

async function keep(store, name) {
  const dir = path.join(store.home, "trees", name)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, "KEEP.txt"), "keep\n")
  return dir
}

function escapeReg(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

async function snapshot(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const rows = await Promise.all(entries.map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name)
    return [file, entry.isFile() && await readFile(file)]
  }))
  rows.sort((a, b) => a[0].localeCompare(b[0]))
  return rows
}

async function boot() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-recover-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  await plugin.setup({
    location: { directory: home },
    options: {},
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) => edit({ update: () => {}, default: () => {} }),
    },
    tool: { transform: async () => {}, hook: async () => {} },
    command: { transform: async (edit) => edit({ add: (command) => { commands[command.name] = command } }) },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      update: async () => {},
      synthetic: async (input) => { synthetics.push(input) },
      form: { create: async () => ({ id: "frm" }), get: async () => ({ state: { status: "answered", answer: {} } }) },
    },
  })
  return { home, commands, synthetics }
}
