// Continuation enforcer: idle steers for a still-open bound task, capped retries.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import {
  decideContinuation,
  openForContinuation,
  waitingOnOwnBackground,
} from "../src/policy/continuation.ts"
import { fullHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

async function ready(h, task = "T-1") {
  await h.size({ task, paths: [h.invoice, h.tax, h.contract] })
  await h.rate({ task, files: [h.invoice], ...known })
  await h.stakes({ task, stakes: "high" })
  await h.brief(task)
  await h.worktree({ task, repo: "app" })
  return path.join(h.home, "repos/app.wt", task)
}

test("openForContinuation keeps impl running and review in-review only", () => {
  assert.equal(openForContinuation("running", "impl/low"), true)
  assert.equal(openForContinuation("in-review", "review"), true)
  assert.equal(openForContinuation("in-review", "impl/high"), false)
  assert.equal(openForContinuation("done", "impl/low"), false)
  assert.equal(openForContinuation("needs-decision", "impl/low"), false)
  assert.equal(openForContinuation("blocked", "review"), false)
})

test("waitingOnOwnBackground ignores descendant-owned work", () => {
  assert.equal(
    waitingOnOwnBackground("chief", [{ kind: "subagent", sessionID: "chief" }]),
    true,
  )
  assert.equal(
    waitingOnOwnBackground("chief", [{ kind: "subagent", sessionID: "child-1" }]),
    false,
  )
})

test("decideContinuation steers then exhausts at the retry cap", () => {
  const base = {
    enabled: true,
    homeWatching: false,
    status: "running",
    label: "impl/low",
    task: "T-1",
    maxRetries: 2,
    sessionID: "child-1",
  }
  const first = decideContinuation({ ...base, steersSoFar: 0 })
  assert.equal(first.action, "steer")
  assert.equal(first.attempt, 1)
  assert.match(first.text, /still running/)
  assert.match(first.text, /steer 1\/2/)
  assert.match(first.text, /needs-decision or blocked with a reason/)

  const second = decideContinuation({ ...base, steersSoFar: 1 })
  assert.equal(second.action, "steer")
  assert.equal(second.attempt, 2)

  const third = decideContinuation({ ...base, steersSoFar: 2 })
  assert.equal(third.action, "exhaust")
  assert.equal(third.status, "needs-decision")
  assert.match(third.reason, /stopped after 2 steers/)
  assert.match(third.text, /Marked needs-decision/)
})

test("decideContinuation skips when disabled, watching home, or waiting on background", () => {
  const base = {
    enabled: true,
    homeWatching: false,
    status: "running",
    label: "impl/low",
    task: "T-1",
    steersSoFar: 0,
    maxRetries: 2,
    sessionID: "child-1",
  }
  assert.equal(decideContinuation({ ...base, enabled: false }).action, "skip")
  assert.equal(decideContinuation({ ...base, homeWatching: true }).reason, "home-watching")
  assert.equal(
    decideContinuation({
      ...base,
      background: [{ kind: "shell", sessionID: "child-1" }],
    }).reason,
    "background",
  )
  assert.equal(
    decideContinuation({ ...base, status: "in-review", label: "impl/low" }).reason,
    "terminal-or-waiting",
  )
})

test("resolveConfig clamps continuationRetries", () => {
  assert.equal(resolveConfig({}).continuationRetries, 2)
  assert.equal(resolveConfig({ continuationRetries: 0 }).continuationRetries, 0)
  assert.equal(resolveConfig({ continuationRetries: 3.9 }).continuationRetries, 3)
  assert.equal(resolveConfig({ continuationRetries: -1 }).continuationRetries, 0)
  assert.equal(resolveConfig({ continuationRetries: "nope" }).continuationRetries, 2)
})

test("idle steers a still-running worker and caps retries", async () => {
  const h = await fullHost({ continuationRetries: 2 })
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  const there = await h.boot(worktree)

  await h.idle(there, child)
  assert.match(await h.taskFile("T-1"), /status: running/)
  assert.equal(there.messages.length, 1)
  assert.match(there.messages[0].text, /steer 1\/2/)
  assert.equal(there.messages[0].sessionID, child)

  await h.idle(there, child)
  assert.match(await h.taskFile("T-1"), /status: running/)
  assert.equal(there.messages.length, 2)
  assert.match(there.messages[1].text, /steer 2\/2/)

  await h.idle(there, child)
  assert.match(await h.taskFile("T-1"), /status: needs-decision/)
  assert.equal(there.messages.length, 3)
  assert.match(there.messages[2].text, /Marked needs-decision/)
  assert.equal(there.messages[2].resume, false)
  const text = await readFile(await h.located("reports", "T-1.md"), "utf8")
  assert.match(text, /status: needs-decision/)
  assert.match(text, /continuation enforcer stopped after 2 steers/)
})

test("a terminal report stops steers, and continuation: false disables them", async () => {
  const h = await fullHost({ continuationRetries: 2 })
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  const there = await h.boot(worktree)
  await h.putState("reports/T-1.md", "status: done\n")
  await h.idle(there, child)
  assert.match(await h.taskFile("T-1"), /status: in-review/)
  assert.equal(there.messages.length, 0)

  const off = await fullHost({ continuation: false })
  const wt = await ready(off)
  const sid = await off.start(await off.delegate("worker", "[impl/low] T-1 x"))
  const thereOff = await off.boot(wt)
  await off.idle(thereOff, sid)
  assert.match(await off.taskFile("T-1"), /status: running/)
  assert.equal(thereOff.messages.length, 0)
})

test("home watching after a move does not steer; in-review impl does not steer", async () => {
  const h = await fullHost({ continuationRetries: 2 })
  const worktree = await ready(h)
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"))
  await h.idle(h.at, child)
  assert.equal(h.messages.length, 0)

  await h.size({ task: "T-2", paths: [h.invoice] })
  await h.rate({ task: "T-2", files: [h.invoice], cause_known: true, design_choice: true })
  await h.stakes({ task: "T-2", stakes: "high" })
  await h.brief("T-2")
  await h.worktree({ task: "T-2", repo: "app" })
  const highTree = path.join(h.home, "repos/app.wt/T-2")
  const impl = await h.start(await h.delegate("worker", "[impl/high] T-2 x"))
  const there = await h.boot(highTree)
  await h.putState("reports/T-2.md", "status: done\n")
  await h.idle(there, impl)
  assert.match(await h.taskFile("T-2"), /status: in-review/)
  assert.equal(there.messages.length, 0)
})
