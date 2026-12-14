import assert from "node:assert/strict"
import { access, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { closeTask, formatClose } from "../src/tools/close.ts"
import {
  lookupPrMerge,
  mergeStateFromAz,
  mergeStateFromGh,
  mergeStateFromGlab,
} from "../src/tools/pr-state.ts"
import { fullHost, git } from "./harness.mjs"

const exists = (p) => access(p).then(() => true, () => false)

async function readyClose(h) {
  await h.size({ task: "T-1", paths: [h.invoice] })
  await h.rate({ task: "T-1", files: [h.invoice], cause_known: true, design_choice: false })
  await h.stakes({ task: "T-1", stakes: "low" })
  await h.brief("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const worktree = path.join(h.home, "repos/app.wt/T-1")
  await h.put("repos/app.wt/T-1/new.ts", "export const n = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "work")
  await h.putState("reports/T-1.md", "status: done\nOpened the pull request.\n")
  const text = await h.taskFile("T-1")
  await writeFile(await h.located("tasks", "T-1.md"), text.replace(/^status: .+$/m, "status: done"))
  await upsertTask(openStore(h.home, h.stateDir), "T-1", {
    review: "finished",
    findings: "none",
    verify: "pass",
    prUrl: "https://github.com/org/app/pull/7",
    prNumber: 7,
  })
  return worktree
}

function closeWith(h, lookupPr, input = { task: "T-1" }) {
  return closeTask(resolveConfig({}), openStore(h.home, h.stateDir), input, { lookupPr })
}

test("lookup parsers read merged, open, and closed pull requests", () => {
  assert.deepEqual(mergeStateFromGh('{"state":"MERGED"}'), { kind: "merged" })
  assert.deepEqual(mergeStateFromGh('{"state":"OPEN"}'), { kind: "open" })
  assert.deepEqual(mergeStateFromGh('{"state":"CLOSED","mergedAt":null}'), { kind: "closed" })
  assert.deepEqual(mergeStateFromAz('{"status":"completed"}'), { kind: "merged" })
  assert.deepEqual(mergeStateFromAz('{"status":"active"}'), { kind: "open" })
  assert.deepEqual(mergeStateFromAz('{"status":"abandoned"}'), { kind: "closed" })
  assert.deepEqual(mergeStateFromGlab('{"state":"merged"}'), { kind: "merged" })
  assert.deepEqual(mergeStateFromGlab('{"state":"opened"}'), { kind: "open" })
  assert.deepEqual(mergeStateFromGlab('{"state":"closed"}'), { kind: "closed" })
})

test("lookupPrMerge asks gh for the recorded URL and reports a failed lookup", async () => {
  const merged = await lookupPrMerge(
    { url: "https://github.com/org/app/pull/7", number: 7, cwd: "/tmp", origin: "https://github.com/org/app.git" },
    {
      which: async (command) => (command === "gh" ? "/usr/bin/gh" : undefined),
      run: async (command, args) => {
        assert.equal(command, "/usr/bin/gh")
        assert.deepEqual(args, ["pr", "view", "https://github.com/org/app/pull/7", "--json", "state,mergedAt"])
        return { code: 0, stdout: '{"state":"MERGED","mergedAt":"2026-12-14T15:03:52Z"}', stderr: "" }
      },
    },
  )
  assert.deepEqual(merged, { kind: "merged" })

  const failed = await lookupPrMerge(
    { url: "https://github.com/org/app/pull/7", cwd: "/tmp", origin: "https://github.com/org/app.git" },
    {
      which: async () => undefined,
      run: async () => ({ code: 1, stdout: "", stderr: "offline" }),
    },
  )
  assert.equal(failed.kind, "unchecked")
  assert.match(failed.reason, /gh is not on the path/)
})

test("task_close closes when the recorded pull request is merged and the local tree has moved", async () => {
  const h = await fullHost()
  const worktree = await readyClose(h)
  await h.put("repos/app.wt/T-1/later.ts", "export const later = true\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "local tree moved")
  const merged = git(h.app, "branch", "--merged")
    .split("\n")
    .map((line) => line.replace(/^[*+]?\s+/, "").trim())
  assert.equal(merged.includes("task/T-1"), false)

  const result = await closeWith(h, async (input) => {
    assert.equal(input.url, "https://github.com/org/app/pull/7")
    assert.equal(input.number, 7)
    return { kind: "merged" }
  })
  assert.match(formatClose(result), /Closed T-1/)
  assert.match(formatClose(result), /https:\/\/github.com\/org\/app\/pull\/7 is merged/)
  assert.match(formatClose(result), /deleted the merged branch task\/T-1/)
  assert.equal(await exists(worktree), false)
  assert.equal(git(h.app, "branch", "--list", "task/T-1"), "")
  assert.equal(await exists(await h.located("tasks/T-1.md")), false)
})

test("task_close closes a merged pull request after the worktree path is gone and the branch remains", async () => {
  const h = await fullHost()
  const worktree = await readyClose(h)
  git(h.app, "worktree", "remove", "--force", worktree)
  assert.equal(git(h.app, "branch", "--list", "task/T-1").includes("task/T-1"), true)

  const result = await closeWith(h, async () => ({ kind: "merged" }))
  assert.match(formatClose(result), /Closed T-1/)
  assert.equal(git(h.app, "branch", "--list", "task/T-1"), "")
  assert.equal(await exists(await h.located("tasks/T-1.md")), false)
})

test("task_close still refuses a dirty worktree when the recorded pull request is merged", async () => {
  const h = await fullHost()
  const worktree = await readyClose(h)
  await writeFile(path.join(worktree, "scratch.txt"), "x")
  await assert.rejects(
    closeWith(h, async () => ({ kind: "merged" })),
    /uncommitted changes[\s\S]*does not remove a dirty worktree/,
  )
  assert.equal(await exists(await h.located("tasks/T-1.md")), true)
})

test("task_close refuses an open, closed, or unchecked recorded pull request", async () => {
  const open = await fullHost()
  const openTree = await readyClose(open)
  await assert.rejects(
    closeWith(open, async () => ({ kind: "open" })),
    /https:\/\/github.com\/org\/app\/pull\/7 is still open[\s\S]*does not remove an unmerged worktree/,
  )
  assert.equal(await exists(openTree), true)
  assert.equal(await exists(await open.located("tasks/T-1.md")), true)

  const closed = await fullHost()
  await readyClose(closed)
  await assert.rejects(
    closeWith(closed, async () => ({ kind: "closed" }), { task: "T-1", force: true }),
    /closed without being merged/,
  )
  assert.equal(await exists(await closed.located("tasks/T-1.md")), true)

  const unchecked = await fullHost()
  await readyClose(unchecked)
  await assert.rejects(
    closeWith(unchecked, async () => ({ kind: "unchecked", reason: "gh is not on the path" })),
    /Could not check whether https:\/\/github.com\/org\/app\/pull\/7 is merged \(gh is not on the path\)/,
  )
  assert.equal(await exists(await unchecked.located("reports/T-1.md")), true)
})

test("task_close keeps the old unmerged refusal when the task has no recorded pull request", async () => {
  const h = await fullHost()
  const worktree = await readyClose(h)
  await upsertTask(openStore(h.home, h.stateDir), "T-1", { prUrl: undefined, prNumber: undefined })
  let lookedUp = false
  await assert.rejects(
    closeWith(h, async () => {
      lookedUp = true
      return { kind: "merged" }
    }),
    /Branch task\/T-1 is not merged[\s\S]*does not remove an unmerged worktree/,
  )
  assert.equal(lookedUp, false)
  assert.equal(await exists(worktree), true)
  await rm(worktree, { recursive: true, force: true }).catch(() => undefined)
})
