// Worktrunk backend for task_worktree / remove / close: stubbed wt, missing CLI, record backend.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import {
  assertWorktrunk,
  ensureWorktrunkCopyIgnoredHook,
  missingWorktrunkMessage,
  setWorktrunkRunner,
  WORKTRUNK_PROJECT_CONFIG,
  worktrunkCommandOf,
} from "../src/store/worktrunk.ts"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost, git } from "./harness.mjs"

const run = promisify(execFile)

/** Stub wt that delegates create/remove to real git worktree so bind's post-checks pass. */
function installGitBackedWtStub(calls) {
  setWorktrunkRunner(async (command, args) => {
    calls.push({ command, args: [...args] })
    if (args[0] === "--version") return { stdout: "wt 0.0-stub", stderr: "" }
    if (args.includes("switch")) {
      const clone = args[args.indexOf("-C") + 1]
      const target = args[args.indexOf("--path") + 1]
      const branch = args.at(-1)
      await mkdir(path.dirname(target), { recursive: true })
      if (args.includes("--create")) {
        const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : "HEAD"
        await run("git", ["-C", clone, "worktree", "add", "-b", branch, target, base])
      } else {
        await run("git", ["-C", clone, "worktree", "add", target, branch])
      }
      return {
        stdout: JSON.stringify({
          action: "created",
          branch,
          path: target,
          created_branch: args.includes("--create"),
        }),
        stderr: "",
      }
    }
    if (args.includes("remove")) {
      const clone = args[args.indexOf("-C") + 1]
      const target = args.at(-1)
      await run("git", ["-C", clone, "worktree", "remove", target])
      await run("git", ["-C", clone, "worktree", "prune"]).catch(() => {})
      return {
        stdout: JSON.stringify({
          kind: "worktree",
          branch: path.basename(target),
          path: target,
          branch_outcome: "deleted",
        }),
        stderr: "",
      }
    }
    if (args.includes("step") && args.includes("copy-ignored")) {
      return { stdout: JSON.stringify({ ok: true, copied: 0 }), stderr: "" }
    }
    throw new Error(`unexpected wt args: ${args.join(" ")}`)
  })
}

test("git.worktrees worktrunk and git.worktrunk resolve under the grouped scheme", () => {
  const cfg = resolveConfig({
    git: { worktrees: "worktrunk", worktrunk: "/opt/wt" },
  })
  assert.equal(cfg.worktreeBackend, "worktrunk")
  assert.equal(cfg.worktrunkCommand, "/opt/wt")
  assert.equal(worktrunkCommandOf(cfg), "/opt/wt")
  assert.equal(worktrunkCommandOf({ worktrunkCommand: "" }), "wt")
  assert.equal(resolveConfig({}).worktreeBackend, "git")
})

test("assertWorktrunk refuses clearly when the CLI is missing (no silent git fallback)", async () => {
  setWorktrunkRunner(async () => {
    throw new Error("ENOENT")
  })
  try {
    await assert.rejects(
      () => assertWorktrunk("wt"),
      (error) => {
        assert.equal(String(error.message), missingWorktrunkMessage("wt"))
        assert.match(String(error.message), /does not fall back/)
        return true
      },
    )
  } finally {
    setWorktrunkRunner(undefined)
  }
})

test("ensureWorktrunkCopyIgnoredHook writes and merges .config/wt.toml", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "chief-wt-hook-"))
  try {
    assert.equal(await ensureWorktrunkCopyIgnoredHook(root), "created")
    const file = path.join(root, WORKTRUNK_PROJECT_CONFIG)
    const first = await readFile(file, "utf8")
    assert.match(first, /\[post-start\]/)
    assert.match(first, /copy = "wt step copy-ignored"/)
    assert.equal(await ensureWorktrunkCopyIgnoredHook(root), "unchanged")

    await writeFile(file, '[post-start]\nserver = "npm run dev"\n')
    assert.equal(await ensureWorktrunkCopyIgnoredHook(root), "updated")
    const merged = await readFile(file, "utf8")
    assert.match(merged, /server = "npm run dev"/)
    assert.match(merged, /copy = "wt step copy-ignored"/)

    await writeFile(file, '[[post-start]]\ninstall = "npm ci"\n')
    assert.equal(await ensureWorktrunkCopyIgnoredHook(root), "updated")
    const pipeline = await readFile(file, "utf8")
    assert.match(pipeline, /\[\[post-start\]\]/)
    assert.match(pipeline, /wt step copy-ignored/)

    await writeFile(file, '[post-start]\ncopy = "echo other"\n')
    assert.equal(await ensureWorktrunkCopyIgnoredHook(root), "updated")
    const alt = await readFile(file, "utf8")
    assert.match(alt, /copy = "echo other"/)
    assert.match(alt, /chief-copy = "wt step copy-ignored"/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("task_worktree with git.worktrees worktrunk uses wt switch and records backend", async () => {
  const calls = []
  installGitBackedWtStub(calls)
  try {
    const h = await fullHost({ git: { worktrees: "worktrunk", worktrunk: "wt-stub" } })
    await h.open({ title: "Worktrunk path", task: "T-wt", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
    const msg = await h.worktree({ task: "T-wt", repo: "app" })
    assert.match(msg, /Worktree:/)
    assert.match(msg, /created/)
    assert.match(msg, /Copied gitignored files/)
    const record = JSON.parse(await readFile(await h.located("worktrees", "T-wt.json"), "utf8"))
    assert.equal(record.backend, "worktrunk")
    const switchCall = calls.find((call) => call.args.includes("switch"))
    assert.ok(switchCall)
    assert.equal(switchCall.command, "wt-stub")
    assert.ok(switchCall.args.includes("--no-cd"))
    assert.ok(switchCall.args.includes("--no-hooks"))
    assert.ok(switchCall.args.includes("--yes"))
    assert.ok(switchCall.args.includes("--format=json"))
    assert.ok(switchCall.args.includes("--path"))
    assert.ok(switchCall.args.includes("--create"))
    const copyCall = calls.find((call) => call.args.includes("copy-ignored"))
    assert.ok(copyCall)
    assert.ok(copyCall.args.includes("step"))
    const hook = await readFile(path.join(record.clone, WORKTRUNK_PROJECT_CONFIG), "utf8")
    assert.match(hook, /wt step copy-ignored/)
    assert.match(hook, /\[post-start\]/)

    const removed = await h.removeWorktree({ task: "T-wt" })
    assert.match(removed, /via Worktrunk/)
    assert.ok(calls.some((call) => call.args.includes("remove") && call.args.includes("--foreground")))
  } finally {
    setWorktrunkRunner(undefined)
  }
})

test("task_worktree worktrunk refuses when wt is missing through the real tool path", async () => {
  setWorktrunkRunner(async () => {
    throw Object.assign(new Error("spawn wt ENOENT"), { code: "ENOENT" })
  })
  try {
    const h = await fullHost({ git: { worktrees: "worktrunk" } })
    await h.open({ title: "Missing wt", task: "T-miss", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
    await assert.rejects(
      () => h.worktree({ task: "T-miss", repo: "app" }),
      /git\.worktrees is "worktrunk".*does not fall back/,
    )
  } finally {
    setWorktrunkRunner(undefined)
  }
})

test("task_close removes a worktrunk-backed worktree via wt (orphan gate still applies)", async () => {
  const calls = []
  installGitBackedWtStub(calls)
  try {
    const h = await fullHost({ git: { worktrees: "worktrunk", worktrunk: "wt-stub" } })
    await h.open({ title: "Close via wt", task: "T-close-wt", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
    await h.worktree({ task: "T-close-wt", repo: "app" })
    const record = JSON.parse(await readFile(await h.located("worktrees", "T-close-wt.json"), "utf8"))
    assert.equal(record.backend, "worktrunk")

    // Same tip as main → already merged; ensure clone is on main so `branch --merged` lists it.
    git(record.clone, "checkout", "-q", "main")
    const merged = git(record.clone, "branch", "--merged")
      .split("\n")
      .map((line) => line.replace(/^[*+]?\s+/, "").trim())
    assert.ok(
      merged.includes(record.branch),
      `expected ${record.branch} in merged branches, got: ${merged.join(", ")}`,
    )
    await h.putState("reports/T-close-wt.md", "status: done\nShipped via Worktrunk.\n")
    const taskText = await readFile(await h.located("tasks", "T-close-wt.md"), "utf8")
    await writeFile(
      await h.located("tasks", "T-close-wt.md"),
      taskText.replace(/^status: .+$/m, "status: done"),
    )
    await upsertTask(openStore(h.home, h.stateDir), "T-close-wt", {
      status: "done",
      findings: "none",
      review: "finished",
      verify: "pass",
    })

    const closed = await h.close({ task: "T-close-wt", outcome: "Shipped via Worktrunk" })
    assert.match(closed, /Closed T-close-wt/)
    assert.match(closed, /via Worktrunk/)
    assert.ok(calls.some((call) => call.args.includes("remove")))
    assert.equal(await readFile(await h.located("worktrees", "T-close-wt.json"), "utf8").then(() => false, () => true), true)

    // #47 orphan gate: live path + missing record still refuses.
    const orphanDir = path.join(h.home, "repos/app.wt/orphan-live")
    await mkdir(orphanDir, { recursive: true })
    await h.open({ title: "Orphan", task: "T-orphan", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
    await writeFile(
      await h.located("tasks", "T-orphan.md"),
      `---\ntask: T-orphan\nstatus: done\nreview: finished\nfindings: none\nworktree: ${orphanDir}\nupdated: 2026-01-01T00:00:00.000Z\n---\n# T-orphan\n`,
    )
    await assert.rejects(
      () => h.close({ task: "T-orphan", force: true }),
      /worktree record is missing/,
    )
    await rm(orphanDir, { recursive: true, force: true })
  } finally {
    setWorktrunkRunner(undefined)
  }
})

test("wtSwitch and wtRemove throw when wt exits nonzero, even with stdout", async () => {
  const failing = async (_command, args) => {
    if (args[0] === "--version") return { stdout: "wt stub", stderr: "" }
    const error = new Error("wt failed: boom")
    error.stdout = JSON.stringify({ action: "created", path: "/x", branch: "b" })
    throw error
  }
  setWorktrunkRunner(failing)
  try {
    const { wtSwitch, wtRemove } = await import("../src/store/worktrunk.ts")
    await assert.rejects(
      wtSwitch({ command: "wt", clone: "/c", branch: "b", path: "/x", create: true }),
      /boom/,
    )
    await assert.rejects(wtRemove({ command: "wt", clone: "/c", target: "/x" }), /boom/)
  } finally {
    setWorktrunkRunner(undefined)
  }
})
