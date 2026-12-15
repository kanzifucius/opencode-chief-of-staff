import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { independentStores, isSqliteStoreFile } from "./harness.mjs"
import { taskGeneration } from "../src/store/history.ts"
import { reconcileProject } from "../src/store/reconcile.ts"
import { runSessionKey } from "../src/store/runs.ts"
import { entryFromTask, renderSessionBrief } from "../src/store/session-codec.ts"
import { renderTask, taskSnapshot } from "../src/store/task-codec.ts"
import { plantBriefFile, plantTaskFile, plantWorktreeFile, reportPath, unboundReport } from "./folder-fixture.mjs"

const when = "`npm test`"
const ac = "The task ships."

async function putTask(store, fields) {
  const file = taskSnapshot({
    status: "queued",
    updated: "2026-01-01T00:00:00.000Z",
    body: `# ${fields.task}\n`,
    doneWhen: when,
    ac,
    ...fields,
  })
  await plantTaskFile(store, file, renderTask(file))
  return taskSnapshot(file)
}

async function putBrief(store, session, tasks, extra = []) {
  const entries = [...tasks.map((task) => entryFromTask(task, true)), ...extra]
  await plantBriefFile(store, session, renderSessionBrief({
    session,
    sessions: [session],
    title: session,
    status: "open",
    updated: "2026-01-01T00:00:00.000Z",
    decisions: [],
    tasks: entries,
    body: "",
  }), [...tasks.map((task) => task.task), ...extra.map((entry) => entry.id).filter(Boolean)])
}

async function treeFor(store, task, { exists = true, ...extra } = {}) {
  const tree = path.join(store.home, "trees", task.task)
  const record = {
    task: task.task,
    repo: task.repo ?? "demo",
    path: extra.path ?? tree,
    branch: task.branch ?? `cos/${task.task}`,
    created: true,
    at: "2026-01-01T00:00:00.000Z",
    ...extra,
    task: extra.task ?? task.task,
  }
  if (exists) await mkdir(record.path, { recursive: true })
  await plantWorktreeFile(store, extra.fileId ?? task.task, record)
  return record
}

async function snapshot(dir) {
  const files = []
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (isSqliteStoreFile(entry.name)) continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else files.push(`${path.relative(dir, full)}\0${await readFile(full, "utf8")}`)
    }
  }
  await walk(dir)
  return files
}

function of(result, category) {
  return result.findings.filter((finding) => finding.category === category)
}

test("live work, a finished archive, and a matching checklist are consistent and read-only", async () => {
  const { left: store } = await independentStores()
  const brief = "ses_live"
  const runTree = path.join(store.home, "trees", "live-run")
  const doneTree = path.join(store.home, "trees", "live-done")
  await mkdir(runTree, { recursive: true })
  await mkdir(doneTree, { recursive: true })
  const fields = { briefSession: brief, doneWhen: when, ac }
  const liveWait = await putTask(store, { ...fields, task: "live-wait", title: "Wait", status: "queued" })
  const liveDone = await putTask(store, {
    ...fields, task: "live-done", title: "Done", status: "done", worktree: doneTree, branch: "cos/live-done", repo: "demo",
  })
  const tasks = [
    liveWait,
    await putTask(store, { ...fields, task: "live-next", title: "Next", status: "queued", blockedBy: ["live-wait"] }),
    await putTask(store, { ...fields, task: "live-tail", title: "Tail", status: "queued", blockedBy: ["live-done"] }),
    await putTask(store, {
      ...fields, task: "live-run", title: "Run", status: "running", worktree: runTree, branch: "cos/live-run", repo: "demo",
    }),
    liveDone,
    await putTask(store, { ...fields, task: "live-review", title: "Review", status: "in-review" }),
    await putTask(store, { ...fields, task: "live-block", title: "Block", status: "blocked" }),
    await putTask(store, { ...fields, task: "live-ask", title: "Ask", status: "needs-decision" }),
  ]
  await putBrief(store, brief, tasks, [{ id: "archived", title: "Archived", open: false, status: "done" }])
  await treeFor(store, tasks.find((task) => task.task === "live-run"))
  await treeFor(store, liveDone)
  const missingReport = await reportPath(store, "live-run")
  await store.save("runs", "cos-aaaaaaaa", {
    runId: "cos-aaaaaaaa", task: "live-run", label: "impl", agent: "worker", parent: "chief",
    routedAt: "2026-01-01T00:00:00.000Z", child: "child-run", startedAt: "2026-01-01T00:01:00.000Z",
    report: missingReport, reportWritten: true,
  })
  await store.save("run-sessions", runSessionKey("child-run"), { ref: "cos-aaaaaaaa" })
  const doneReport = await reportPath(store, "live-done")
  await mkdir(path.dirname(doneReport), { recursive: true })
  await writeFile(doneReport, "status: done\n")
  await writeFile(await reportPath(store, "live-done", "-standards"), "standards\n")
  await store.save("runs", "cos-bbbbbbbb", {
    runId: "cos-bbbbbbbb", task: "live-done", label: "impl", agent: "worker", parent: "chief",
    routedAt: "2026-01-01T00:00:00.000Z", child: "child-done", startedAt: "2026-01-01T00:02:00.000Z",
    finishedAt: "2026-01-01T00:03:00.000Z", outcome: "done", report: doneReport, reportWritten: true,
    result: { status: "done", summary: "Shipped", evidence: [], changedFiles: [], issues: [] },
  })
  await store.save("run-sessions", runSessionKey("child-done"), { ref: "cos-bbbbbbbb" })
  await store.save("runs", "cos-cccccccc", {
    runId: "cos-cccccccc", task: "archived", label: "impl", agent: "worker", parent: "chief",
    routedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:04:00.000Z", outcome: "done",
    report: await reportPath(store, "archived"), reportWritten: true,
  })
  await store.save("history", "archive-archived", {
    task: "archived", title: "Archived", terminal: "completed", briefSession: brief,
    closedAt: "2026-01-02T00:00:00.000Z", revision: "abc",
  })
  await store.save("closures", "archived", { key: "previous", stage: "cleanup", terminal: "completed", force: false })

  const before = await snapshot(store.file())
  const result = await reconcileProject(store)
  assert.deepEqual(result.findings, [])
  assert.equal(result.consistent, true)
  assert.deepEqual(await snapshot(store.file()), before)
})

test("an interrupted closure is resumable, a held lock and a stale generation are not findings", async () => {
  const { left: store } = await independentStores()
  const task = await putTask(store, { task: "demo", title: "Demo", status: "running", briefSession: "ses_demo" })
  await putBrief(store, "ses_demo", [task])
  const { key } = await taskGeneration(store, "demo")
  await store.save("closures", "demo", { key, stage: "wiki", terminal: "completed", force: false })
  const open = await reconcileProject(store)
  assert.equal(open.consistent, false)
  assert.deepEqual(open.findings.map((finding) => finding.remedy), ["resume-closure"])
  assert.match(open.findings[0].summary, /stopped at wiki/)

  await mkdir(store.file("locks"), { recursive: true })
  await mkdir(store.file("locks", "demo"))
  const held = await reconcileProject(store)
  assert.deepEqual(held.findings, [])
  await store.remove("closures", "demo")

  const fresh = await putTask(store, { task: "fresh", title: "Fresh", status: "queued", briefSession: "ses_fresh" })
  await putBrief(store, "ses_fresh", [fresh])
  await store.save("closures", "fresh", { key: "not-this-generation", stage: "wiki", terminal: "completed", force: false })
  assert.deepEqual((await reconcileProject(store)).findings.filter((finding) => finding.task === "fresh"), [])
})

test("a changed worktree binding stays on the closure and is not a second worktree finding", async () => {
  const { left: store } = await independentStores()
  const tree = path.join(store.home, "trees", "bound")
  await mkdir(tree, { recursive: true })
  const task = await putTask(store, {
    task: "bound", title: "Bound", status: "done", briefSession: "ses_bound",
    worktree: tree, branch: "cos/bound", repo: "demo",
  })
  await putBrief(store, "ses_bound", [task])
  const record = await treeFor(store, task, { path: tree, exists: false })
  const { key } = await taskGeneration(store, "bound")
  await store.save("closures", "bound", {
    key, stage: "validated", terminal: "completed", force: false,
    binding: { ...record, path: path.join(store.home, "trees", "moved-bound") },
  })
  const result = await reconcileProject(store)
  assert.deepEqual(result.findings.map((finding) => finding.category), ["closure"])
  assert.equal(result.findings[0].remedy, "resume-closure")
  assert.match(result.findings[0].summary, /no longer matches the closure binding/)
})

test("a closure whose task file is already gone names whether close can resume", async () => {
  const { left: store } = await independentStores()
  await store.save("closures", "early", { key: "gone", stage: "validated", terminal: "completed", force: false })
  await store.save("closures", "late", { key: "gone", stage: "checklist", terminal: "completed", force: false })
  const result = await reconcileProject(store)
  const early = result.findings.find((finding) => finding.task === "early")
  const late = result.findings.find((finding) => finding.task === "late")
  assert.equal(early.remedy, "resolve-orphan")
  assert.match(early.summary, /Close will refuse to resume/)
  assert.equal(late.remedy, "resume-closure")
  assert.match(late.summary, /finish cleanup/)
})

test("a checked-off checklist during cleanup is not drift, and an open one is", async () => {
  const { left: store } = await independentStores()
  const running = await putTask(store, { task: "running-close", title: "Running", status: "running", briefSession: "ses_close" })
  const openTask = await putTask(store, { task: "still-open", title: "Open", status: "done", briefSession: "ses_close" })
  await putBrief(store, "ses_close", [openTask], [{ id: running.task, title: running.title, open: false, status: "done" }])
  for (const id of [running.task, openTask.task]) {
    const { key } = await taskGeneration(store, id)
    await store.save("closures", id, { key, stage: "checklist", terminal: "abandoned", force: true })
  }
  const result = await reconcileProject(store)
  assert.equal(of(result, "checklist").some((finding) => finding.task === running.task), false)
  const checklist = of(result, "checklist").find((finding) => finding.task === openTask.task)
  assert.equal(checklist.remedy, "rebuild-checklist")
  assert.match(checklist.summary, /still has it open/)
  assert.equal(of(result, "closure").length, 2)
  assert.ok(of(result, "closure").every((finding) => finding.remedy === "resume-closure"))
})

test("worktree disagreements name reassociation, and a present matching tree does not", async () => {
  const { left: store } = await independentStores()
  const present = path.join(store.home, "trees", "present")
  const other = path.join(store.home, "trees", "other")
  const elsewhere = path.join(store.home, "trees", "elsewhere")
  const shared = path.join(store.home, "trees", "shared")
  await mkdir(present, { recursive: true })
  await mkdir(other, { recursive: true })
  await mkdir(elsewhere, { recursive: true })
  await mkdir(shared, { recursive: true })
  const recorded = await putTask(store, {
    task: "recorded", title: "Recorded", status: "running", worktree: present, branch: "cos/recorded", repo: "demo",
  })
  await treeFor(store, recorded, { path: present, exists: false })
  const moved = await putTask(store, {
    task: "moved", title: "Moved", status: "running", worktree: other, branch: "cos/moved", repo: "demo",
  })
  await treeFor(store, moved, { path: elsewhere, exists: false })
  const missing = await putTask(store, {
    task: "missing-record", title: "Missing", status: "running", worktree: other, branch: "cos/missing-record", repo: "demo",
  })
  const absent = path.join(store.home, "trees", "absent")
  const gone = await putTask(store, {
    task: "gone-tree", title: "Gone", status: "running", worktree: absent, branch: "cos/gone-tree", repo: "demo",
  })
  await treeFor(store, gone, { path: absent, exists: false })
  await putTask(store, { task: "share-a", title: "A", status: "running", worktree: shared, branch: "cos/share-a", repo: "demo" })
  await putTask(store, { task: "share-b", title: "B", status: "running", worktree: shared, branch: "cos/share-b", repo: "demo" })
  await treeFor(store, { task: "share-a", branch: "cos/share-a", repo: "demo" }, { path: shared })
  await treeFor(store, { task: "share-b", branch: "cos/share-b", repo: "demo" }, { path: shared })
  await plantWorktreeFile(store, "orphan", { task: "orphan", path: path.join(store.home, "trees", "orphan"), branch: "cos/orphan", repo: "demo", created: true })
  await store.save("history", "old", {
    task: "old-task", title: "Old", terminal: "completed", closedAt: "2026-01-02T00:00:00.000Z", revision: "abc",
  })
  await plantWorktreeFile(store, "old-task", {
    task: "old-task", path: path.join(store.home, "trees", "old-task"), branch: "cos/old-task", repo: "demo", created: true,
  })

  const result = await reconcileProject(store)
  const worktrees = of(result, "worktree")
  assert.equal(worktrees.some((finding) => finding.task === "recorded"), false)
  assert.match(worktrees.find((finding) => finding.task === "moved").summary, /but the worktree record names/)
  assert.match(worktrees.find((finding) => finding.task === "missing-record").summary, /is missing/)
  assert.match(worktrees.find((finding) => finding.task === missing.task).summary, /still on disk/)
  assert.match(worktrees.find((finding) => finding.task === "gone-tree").summary, /not on disk/)
  assert.match(worktrees.find((finding) => !finding.task).summary, /share-a and share-b/)
  assert.equal(worktrees.find((finding) => finding.task === "orphan").remedy, "resolve-orphan")
  assert.match(worktrees.find((finding) => finding.task === "old-task").summary, /after the task was archived/)
  assert.ok(worktrees.every((finding) => finding.remedy === "reassociate-worktree" || finding.remedy === "resolve-orphan"))
})

test("runs and reports: unfinished work is kept, claimed and orphaned files are not", async () => {
  const { left: store } = await independentStores()
  await putTask(store, { task: "active", title: "Active", status: "running" })
  const report = await reportPath(store, "active")
  await store.save("runs", "cos-11111111", {
    runId: "cos-11111111", task: "active", child: "child", startedAt: "2026-01-01T00:00:00.000Z",
    report, reportWritten: true,
  })
  await store.save("run-sessions", runSessionKey("child"), { ref: "cos-11111111" })
  await store.save("runs", "cos-22222222", {
    runId: "cos-22222222", task: "active", finishedAt: "2026-01-01T00:01:00.000Z", outcome: "interrupted",
    report: await reportPath(store, "active", "-never"),
  })
  await store.save("runs", "cos-33333333", {
    runId: "cos-33333333", task: "active", finishedAt: "2026-01-01T00:02:00.000Z", outcome: "done",
    report, reportWritten: true, result: { status: "done", summary: "Shipped" },
  })
  await store.save("runs", "cos-44444444", { runId: "cos-44444444", task: "ghost" })
  await store.save("runs", "cos-66666666", {
    runId: "cos-66666666", task: "active", child: "unindexed", startedAt: "2026-01-01T00:05:00.000Z",
  })
  await store.save("run-sessions", "abcd", { ref: "cos-99999999" })
  await mkdir(path.dirname(unboundReport(store, "ghost.md")), { recursive: true })
  await writeFile(unboundReport(store, "ghost.md"), "orphan\n")
  // Leftover unreadable JSON beside the SQLite store still surfaces as a reconcile finding.
  await mkdir(store.file("runs"), { recursive: true })
  await writeFile(store.file("runs", "cos-55555555.json"), "{")
  await store.save("history", "kept", {
    task: "kept", title: "Kept", terminal: "completed", closedAt: "2026-01-03T00:00:00.000Z", revision: "abc",
  })
  await writeFile(unboundReport(store, "kept.md"), "left behind\n")

  const before = await snapshot(store.file())
  const result = await reconcileProject(store)
  assert.deepEqual(await snapshot(store.file()), before)
  assert.equal(result.findings.some((finding) => finding.runId === "cos-11111111"), false)
  assert.equal(result.findings.some((finding) => finding.runId === "cos-22222222"), false)
  const missing = result.findings.find((finding) => finding.runId === "cos-33333333")
  assert.equal(missing.category, "report")
  assert.equal(missing.remedy, "resolve-orphan")
  assert.match(missing.summary, /An unfinished run is not treated as missing/)
  const index = result.findings.find((finding) => finding.summary.includes("cos-99999999"))
  assert.equal(index.category, "run")
  assert.equal(index.remedy, "resolve-orphan")
  assert.match(result.findings.find((finding) => finding.runId === "cos-44444444").summary, /no active record/)
  assert.match(result.findings.find((finding) => finding.runId === "cos-66666666").summary, /session index is missing/)
  assert.match(result.findings.find((finding) => finding.summary.includes("ghost.md")).summary, /no active task, terminal archive, or closure/)
  assert.match(result.findings.find((finding) => finding.task === "kept").summary, /remains after kept was archived/)
  assert.match(result.findings.find((finding) => finding.summary.includes("cos-55555555")).summary, /not valid JSON/)
  assert.equal(result.consistent, false)
})

test("dependencies distinguish a pending edge from a missing, unsuccessful, cross-brief, or cyclic one", async () => {
  const { left: store } = await independentStores()
  const brief = "ses_deps"
  const waiting = await putTask(store, { task: "waiting", title: "Waiting", briefSession: brief, blockedBy: ["open-dep"] })
  const openDep = await putTask(store, { task: "open-dep", title: "Open", briefSession: brief, status: "running" })
  const satisfied = await putTask(store, { task: "satisfied", title: "Satisfied", briefSession: brief, blockedBy: ["done-dep"] })
  const doneDep = await putTask(store, { task: "done-dep", title: "Done", briefSession: brief, status: "done" })
  const lost = await putTask(store, { task: "lost", title: "Lost", briefSession: brief, blockedBy: ["no-such"] })
  const failed = await putTask(store, { task: "failed", title: "Failed", briefSession: brief, blockedBy: ["dropped"] })
  const other = await putTask(store, { task: "other-brief", title: "Other", briefSession: "ses_other", blockedBy: ["open-dep"] })
  const cycleA = await putTask(store, { task: "cycle-a", title: "A", briefSession: brief, blockedBy: ["cycle-b"] })
  const cycleB = await putTask(store, { task: "cycle-b", title: "B", briefSession: brief, blockedBy: ["cycle-a"] })
  await putBrief(store, brief, [waiting, openDep, satisfied, doneDep, lost, failed, cycleA, cycleB])
  await putBrief(store, "ses_other", [other])
  await store.save("history", "dropped", {
    task: "dropped", title: "Dropped", terminal: "abandoned", briefSession: brief,
    closedAt: "2026-01-02T00:00:00.000Z", revision: "abc",
  })
  await store.save("history", "completed-old", {
    task: "done-dep", title: "Old", terminal: "cancelled", briefSession: brief,
    closedAt: "2026-01-01T00:00:00.000Z", revision: "old",
  })

  const result = await reconcileProject(store)
  const deps = of(result, "dependency")
  assert.equal(deps.some((finding) => finding.task === "waiting" || finding.task === "satisfied"), false)
  assert.match(deps.find((finding) => finding.task === "lost").summary, /no task record/)
  assert.match(deps.find((finding) => finding.task === "failed").summary, /was abandoned/)
  assert.match(deps.find((finding) => finding.task === "other-brief").summary, /session brief ses_deps/)
  assert.equal(deps.filter((finding) => finding.summary.includes("cycles")).length, 2)
  assert.ok(deps.every((finding) => finding.remedy === "reconcile-dependency"))
  assert.equal(of(result, "checklist").length, 0)
})

test("checklist drift, a phantom open entry, a missing brief, and a closed ledger", async () => {
  const { left: store } = await independentStores()
  const bound = await putTask(store, { task: "bound", title: "Bound", status: "running", briefSession: "ses_list" })
  const absent = await putTask(store, { task: "absent", title: "Absent", status: "queued", briefSession: "ses_list" })
  const drifted = entryFromTask(bound, true)
  drifted.title = "Wrong"
  await putBrief(store, "ses_list", [], [
    drifted,
    { id: "phantom", title: "Phantom", open: true },
    { id: "ledger", title: "Ledger", open: false, status: "done" },
  ])
  await putTask(store, { task: "unbound", title: "Unbound", briefSession: "ses_missing" })
  const result = await reconcileProject(store)
  const checks = of(result, "checklist")
  assert.match(checks.find((finding) => finding.task === "bound").summary, /does not match bound/)
  assert.match(checks.find((finding) => finding.task === "phantom").summary, /no bound task supplies it/)
  assert.match(checks.find((finding) => finding.task === "absent").summary, /does not list it/)
  assert.equal(checks.some((finding) => finding.task === "ledger"), false)
  assert.equal(checks.find((finding) => finding.task === "unbound").remedy, "resolve-orphan")
  assert.match(checks.find((finding) => finding.task === "unbound").summary, /no session brief has that key/)
  assert.ok(checks.filter((finding) => finding.task !== "unbound").every((finding) => finding.remedy === "rebuild-checklist"))
  assert.equal(result.findings.some((finding) => finding.task === absent.task && finding.category !== "checklist"), false)
})
