// task_verify / task_close / session_close against session checklist entries.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile, rm } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { foldLine, formatClose } from "../src/tools/close.ts"
import { openStore } from "../src/store/paths.ts"
import { loadSessionDoc } from "../src/store/sessions.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"


test("task_verify runs Done when from the session checklist entry", async () => {
  const h = await fullHost({ verifyTimeoutMs: 15_000 })
  await h.sessionStart({ title: "Verify sprint", session: "ses_verify" })
  await h.open({
    title: "Check pass",
    task: "check-pass",
    session: "ses_verify",
    doneWhen: '`node -e "process.exit(0)"`',
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const raw = await readFile(await h.located("sessions/ses_verify.md"), "utf8")
  await h.putState(
    "sessions/ses_verify.md",
    raw
      .replace(/^## Problem$/m, "## Problem\nverify slice")
      .replace(/^## Solution$/m, "## Solution\ntests"),
  )
  await h.worktree({ task: "check-pass", repo: "app" })
  assert.match(await h.verify({ task: "check-pass" }), /^Verify: pass/)
})

test("task_close checks off the session entry and keeps the session", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Close sprint", session: "ses_close" })
  await h.open({
    title: "Closable",
    task: "closable-1",
    session: "ses_close",
    doneWhen: "`npm test`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "closable-1", {
    status: "done",
    findings: "none",
    review: "finished",
    verify: "pass",
    sessionKey: "ses_close",
  })
  const out = await h.close({ task: "closable-1", outcome: "Shipped" })
  assert.match(out, /Closed closable-1/)
  assert.match(out, /checked off closable-1 on session ses_close/)
  const doc = await loadSessionDoc(store, "ses_close")
  assert.ok(doc)
  assert.equal(doc.status, "open")
  assert.equal(doc.tasks[0].open, false)
  assert.equal(doc.tasks[0].status, "done")
  await assert.rejects(() => h.taskFile("closable-1"), /ENOENT|no such file/i)
})

test("task_close deletes the pull-request body report with the other per-task files", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "PR close", session: "ses_pr_close" })
  await h.open({
    title: "Close pr body",
    task: "pr-body",
    session: "ses_pr_close",
    doneWhen: "`true`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "pr-body", { status: "done", findings: "none", review: "finished", verify: "pass", sessionKey: "ses_pr_close" })
  await h.putState("reports/pr-body.md", "status: done\nShipped.\n")
  await h.putState("reports/pr-body-pr.md", "# Pull request body\n")
  await h.putState("reports/pr-body-standards.md", "Standards: approve.\n")
  await h.putState("reports/pr-body-spec.md", "Spec: approve.\n")
  const out = await h.close({ task: "pr-body", outcome: "Shipped" })
  assert.match(out, /Closed pr-body/)
  assert.match(out, /reports\/pr-body-pr\.md/)
  assert.equal(existsSync(await h.located("reports/pr-body.md")), false)
  assert.equal(existsSync(await h.located("reports/pr-body-pr.md")), false)
  assert.equal(existsSync(await h.located("reports/pr-body-standards.md")), false)
  assert.equal(existsSync(await h.located("reports/pr-body-spec.md")), false)
  assert.equal(existsSync(await h.located("tasks/pr-body.md")), false)
})

test("task_close refuses an unmerged worktree and leaves the pull-request body report", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  await upsertTask(openStore(h.home, h.stateDir), "T-1", { status: "done", findings: "none", review: "finished", verify: "pass" })
  const tree = path.join(h.home, "repos/app.wt/T-1")
  await h.putState("reports/T-1.md", "status: done\nWork.\n")
  await h.putState("reports/T-1-pr.md", "# unmerged body\n")
  await h.put("repos/app.wt/T-1/new.ts", "x")
  execFileSync("git", ["-C", tree, "add", "-A"])
  execFileSync("git", ["-C", tree, "commit", "-q", "-m", "work"])
  await assert.rejects(
    () => h.close({ task: "T-1" }),
    /is not merged[\s\S]*does not remove an unmerged worktree/,
  )
  assert.equal(existsSync(await h.located("tasks/T-1.md")), true)
  assert.equal(existsSync(await h.located("reports/T-1.md")), true)
  assert.equal(existsSync(await h.located("reports/T-1-pr.md")), true)
  assert.equal(existsSync(await h.located("worktrees/T-1.json")), true)
})

test("session_close refuses open checklist tasks unless force, then archives in place", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Archive", session: "ses_archive" })
  await h.open({ title: "Still open", task: "still-open", session: "ses_archive", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  await assert.rejects(
    h.sessionClose({ session: "ses_archive" }),
    /still has open checklist tasks \(still-open\)/,
  )
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "still-open", { status: "done", findings: "none", review: "finished", verify: "pass", sessionKey: "ses_archive" })
  await h.close({ task: "still-open", outcome: "Done" })
  assert.match(
    await h.sessionClose({ session: "ses_archive" }),
    /Archived session ses_archive.*kept on disk/i,
  )
  const doc = await loadSessionDoc(store, "ses_archive")
  assert.ok(doc)
  assert.equal(doc.status, "closed")
  await assert.rejects(
    () => h.docResume({ session: "ses_lonely" }),
    /No open session to resume/,
  )
  assert.match(await h.sessionClose({ session: "ses_archive" }), /already closed/)
})

test("session_close force archives while checklist tasks remain open", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Force archive", slug: "force-sprint", session: "ses_force" })
  await h.open({ title: "Left open", task: "left-open", session: "ses_force", doneWhen: "`true`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  assert.match(
    await h.sessionClose({ session: "ses_force", force: true }),
    /Forced with open tasks still listed: left-open/,
  )
  const store = openStore(h.home, h.stateDir)
  assert.equal((await loadSessionDoc(store, "force-sprint"))?.status, "closed")
  await assert.rejects(
    () => h.docResume({ slug: "force-sprint", session: "ses_later" }),
    /is closed/,
  )
})

test("task_close still checks off a checklist entry when session_key is stale", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Stale pointer", session: "ses_real" })
  await h.open({
    title: "Ghost pointer",
    task: "ghost-pointer",
    session: "ses_real",
    doneWhen: "`true`",
    ac: "WHEN the task is done, the system SHALL pass its checks.",
  })
  const store = openStore(h.home, h.stateDir)
  // Bound session_key points nowhere; the real doc still lists the task as open.
  await upsertTask(store, "ghost-pointer", {
    status: "done",
    findings: "none",
    review: "finished",
    verify: "pass",
    sessionKey: "ses_missing",
  })
  const out = await h.close({ task: "ghost-pointer", outcome: "Swept" })
  assert.match(out, /Closed ghost-pointer/)
  assert.match(out, /checked off ghost-pointer on session ses_real/)
  assert.equal((out.match(/could not update session checklist/g) || []).length, 0)
  assert.equal((out.match(/checked off ghost-pointer/g) || []).length, 1)
  const doc = await loadSessionDoc(store, "ses_real")
  assert.equal(doc?.tasks[0].open, false)
  assert.equal(doc?.tasks[0].status, "done")
  assert.match(await h.sessionClose({ session: "ses_real" }), /Archived session ses_real/)
})

test("task_close refuses when a worktree directory remains without a worktrees record", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const worktree = path.join(h.home, "repos/app.wt/T-1")
  assert.equal(existsSync(worktree), true)
  await rm(await h.located("worktrees/T-1.json"))
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done", findings: "none", review: "finished", verify: "pass" })
  await assert.rejects(
    () => h.close({ task: "T-1", outcome: "Should refuse" }),
    /still exists.*worktree record is missing|worktree record is missing/i,
  )
  assert.equal(existsSync(worktree), true)
  assert.equal(existsSync(await h.located("tasks/T-1.md")), true)
})

test("formatClose prints checklist notes once and foldLine avoids a double full stop", () => {
  const text = formatClose({
    task: "once-1",
    wikiLine: "- once-1 — Shipped",
    wikiFile: "/tmp/wiki/closed-tasks.md",
    deleted: [".chief/tasks/once-1.md"],
    notes: [
      "folded into wiki/closed-tasks.md",
      "checked off once-1 on session ses_x (session kept until session_close)",
      "Reopen needs a new task id (or a fresh doc and worktree). Closed state is not resurrected.",
    ],
  })
  assert.equal((text.match(/checked off once-1/g) || []).length, 1)
  assert.match(text, /Reopen needs a new task id/)
  assert.equal(
    foldLine("t-1", { title: "Fix", outcome: "Shipped slice.", doneWhen: "`npm test`" }),
    "- t-1 Fix — Shipped slice. Done when: `npm test`",
  )
})
