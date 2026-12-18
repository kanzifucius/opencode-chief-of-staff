// Leftover worktree folders keep uncommitted work, and delegated children always get task_submit
// resolved from the task's own session, whatever session the parent chat is bound to.
import assert from "node:assert/strict"
import { access, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { openStore } from "../src/store/paths.ts"
import { closeTask, formatClose } from "../src/tools/close.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { stripPluginTools } from "../src/policy/tool-access.ts"
import { resolvePrSession } from "../src/tools/pr.ts"
import { findSessionDoc } from "../src/store/sessions.ts"
import { fullHost, git } from "./harness.mjs"
import { rm } from "node:fs/promises"

const exists = (p) => access(p).then(() => true, () => false)
const merged = async () => ({ kind: "merged" })
const store = (h) => openStore(h.home, h.stateDir)

async function leftover(h, task = "T-1") {
  await h.doc(task)
  await h.worktree({ task, repo: "app" })
  const worktree = path.join(h.home, "worktrees/app", task)
  await h.put(`worktrees/app/${task}/${task}.ts`, "export const n = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "work")
  await upsertTask(store(h), task, { status: "done", prUrl: "https://github.com/org/app/pull/7", prNumber: 7 })
  await rm(path.join(h.app, ".git/worktrees", task), { recursive: true, force: true })
  return worktree
}
const close = (h) => closeTask(resolveConfig({}), store(h), { task: "T-1" }, { lookupPr: merged })

test("A: a leftover folder with untracked files is kept and the files are reported", async () => {
  const h = await fullHost()
  const worktree = await leftover(h)
  await writeFile(path.join(worktree, "precious.txt"), "do not lose me")
  await assert.rejects(close(h), (error) => {
    assert.match(error.message, new RegExp(worktree.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    assert.match(error.message, /precious\.txt/)
    return true
  })
  assert.equal(await exists(path.join(worktree, "precious.txt")), true)
})

test("A: a leftover folder with a modified tracked file is kept", async () => {
  const h = await fullHost()
  const worktree = await leftover(h)
  await writeFile(path.join(worktree, "T-1.ts"), "export const n = 2\n")
  await assert.rejects(close(h), /T-1\.ts/)
  assert.equal(await exists(worktree), true)
})

test("A: a leftover folder that cannot be inspected is kept", async () => {
  const h = await fullHost()
  const worktree = await leftover(h)
  git(h.app, "branch", "-D", "task/T-1")
  await assert.rejects(close(h), /could not be inspected/)
  assert.equal(await exists(worktree), true)
})

test("A: a clean leftover folder is still removed", async () => {
  const h = await fullHost()
  const worktree = await leftover(h)
  const result = await close(h)
  assert.match(formatClose(result), /leftover folder/)
  assert.equal(await exists(worktree), false)
})

const submitInput = { task: "T-1", status: "done", summary: "ok", evidence: [], changedFiles: [], issues: [] }

for (const agent of ["reviewer", "worker"]) {
  test(`B: a ${agent} keeps task_submit when the parent chat is bound to another, closed session`, async () => {
    const h = await fullHost()
    await h.sessionStart({ session: "ses_parent", slug: "old-session" })
    await h.sessionClose({ session: "old-session", force: true })
    assert.equal((await findSessionDoc(store(h), "old-session"))?.status, "closed", "precondition: the parent session is closed")
    await h.doc("T-1")
    await h.worktree({ task: "T-1", repo: "app" })
    const label = agent === "reviewer" ? "[review/spec]" : "[impl]"
    const child = await h.start(await h.delegate(agent, `${label} T-1`, { parent: "ses_parent" }))
    const tools = { task_submit: {}, task_open: {}, task_pr: {} }
    stripPluginTools(tools, agent, resolveConfig({}))
    assert.ok("task_submit" in tools)
    const result = await h.at.tools.task_submit.execute(submitInput, { sessionID: child, agent })
    assert.match(result.content, /Submitted/)
    const task = await h.getTask("T-1")
    assert.equal(task.sessionKey, "h-doc")
  })
}

test("B: task_pr resolves the session from the task when the session param is unknown or missing", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await upsertTask(store(h), "T-1", { session: "ses_bound" })
  const task = await h.getTask("T-1")
  assert.equal(await resolvePrSession(store(h), task, "ses_unknown"), "ses_bound")
  assert.equal(await resolvePrSession(store(h), task, undefined), "ses_bound")
  assert.equal(await resolvePrSession(store(h), { sessionKey: "no-such-doc" }, "ses_unknown"), "ses_unknown")
  assert.equal(await resolvePrSession(store(h), task, "ses_unknown", "ses_caller"), "ses_caller")
})

test("B: task_findings and task_verify need no chat session, only the task's own", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const findings = await h.at.tools.task_findings.execute({ task: "T-1", action: "list" }, { sessionID: "ses_other_chat", agent: "chief" })
    .catch((error) => error)
  assert.doesNotMatch(String(findings?.message ?? ""), /[Ss]ession not found|No session for T-1/)
  const verify = await h.verify({ task: "T-1" }, { sessionID: "ses_other_chat", agent: "chief" }).catch((error) => error)
  assert.doesNotMatch(String(verify?.message ?? ""), /[Ss]ession not found|No session for T-1/)
})
