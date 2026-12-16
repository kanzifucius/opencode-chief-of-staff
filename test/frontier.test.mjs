// Frontier gate: implement waits for open blockers.
import assert from "node:assert/strict"
import { readFile, rm, writeFile } from "node:fs/promises"
import { test } from "node:test"
import { fullHost } from "./harness.mjs"

const SESSION = "chief-frontier"
const doneWhen = "`npm test`"
const ac = "WHEN the task is done, the system SHALL pass its checks."

async function readyDoc(h, title) {
  await h.sessionStart({ title, session: SESSION })
  const raw = await readFile(await h.located(`sessions/${SESSION}.md`), "utf8")
  await h.putState(
    `sessions/${SESSION}.md`,
    raw.replace(/^## Problem$/m, "## Problem\nship the frontier").replace(/^## Solution$/m, "## Solution\ntask records"),
  )
}

async function prepared(h, task) {
  const extra = await h.put("repos/app/src/other.ts", "export const other = 1\n")
  await h.stakes({ task, stakes: "low" })
}

test("flag on refuses implement until the blocker is done", async () => {
  const h = await fullHost({ session: SESSION, features: { frontier: true } })
  await readyDoc(h, "Frontier on")
  await h.open({ session: SESSION, task: "front-base", title: "Base", doneWhen, ac })
  await h.open({ session: SESSION, task: "front-wait", title: "Wait", doneWhen, ac, blockedBy: ["front-base"] })
  await h.open({ session: SESSION, task: "front-ready", title: "Ready", doneWhen, ac })
  await prepared(h, "front-wait")
  await h.worktree({ task: "front-wait", repo: "app" })
  await assert.rejects(
    h.delegate("worker", "[impl/normal] front-wait x"),
    /front-wait is waiting on front-base\. Ready: front-base, front-ready\. Start only a ready task\./,
  )
  await assert.rejects(
    h.delegate("reviewer", "[review/spec] front-wait x"),
    /front-wait is waiting on front-base/,
  )
  const file = await h.located("tasks", "front-base.md")
  await writeFile(file, (await readFile(file, "utf8")).replace(/^status: .*/m, "status: done"))
  const sent = await h.delegate("worker", "[impl/normal] front-wait x")
  assert.equal(sent.agent, "worker")
})

test("flag on refuses a missing blocker and allows lookup while waiting", async () => {
  const h = await fullHost({ session: SESSION, features: { frontier: true } })
  await readyDoc(h, "Frontier closed")
  await h.open({ session: SESSION, task: "front-base", title: "Base", doneWhen, ac })
  await h.open({ session: SESSION, task: "front-wait", title: "Wait", doneWhen, ac, blockedBy: ["front-base"] })
  await prepared(h, "front-wait")
  await h.worktree({ task: "front-wait", repo: "app" })
  const lookup = await h.delegate("scout", "[lookup] front-wait x")
  assert.equal(lookup.agent, "scout")
  await rm(await h.located("tasks", "front-base.md"))
  assert.match(await h.status({ task: "front-base" }), /missing.*legacy/i)
  assert.match(await h.status({}), /front-base:missing/)
  await assert.rejects(h.delegate("worker", "[impl/normal] front-wait x"), /missing.*legacy/i)
})

test("flag on refuses a chief product edit for the only waiting task", async () => {
  const h = await fullHost({ session: SESSION, features: { frontier: true } })
  await readyDoc(h, "Self impl")
  await h.open({ session: SESSION, task: "front-base", title: "Base", doneWhen, ac })
  await h.open({ session: SESSION, task: "front-self", title: "Self", doneWhen, ac, blockedBy: ["front-base"] })
  await h.stakes({ task: "front-self", stakes: "low" })
  await assert.rejects(
    h.at.hooks["execute.before"]({
      tool: "edit",
      agent: "chief",
      sessionID: SESSION,
      input: { path: h.invoice },
      id: "edit-1",
      messageID: "m1",
    }),
    /front-self is waiting on front-base/,
  )
})
