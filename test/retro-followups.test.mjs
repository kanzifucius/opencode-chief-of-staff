// Retro follow-ups: pr-creator report permission, structured dirty entries, and slug-only session identity.
import assert from "node:assert/strict"
import { mkdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { worktreeLockRules } from "../src/agents/lockdown.ts"
import { openStore } from "../src/store/paths.ts"
import { dbGetSession, dbSaveSession, dbGetPointer } from "../src/store/session-db.ts"
import { findSessionDoc } from "../src/store/sessions.ts"
import { leftoverDirtyFiles } from "../src/store/worktrees.ts"
import { fullHost, git } from "./harness.mjs"

test("A: worktree lock rules let pr-creator write only its own report", () => {
  const report = "/home/proj/.chief/sessions/s/reports/T-1-pr.md"
  const rules = worktreeLockRules({ home: "/home/proj", worktree: "/home/proj/worktrees/app/T-1", clone: "/home/proj/repos/app", extraWritablePath: report })
  assert.deepEqual(rules.at(-1), { action: "edit", resource: report, effect: "allow" })
  assert.equal(rules.filter((rule) => rule.resource === report).length, 1)
  assert.ok(rules.some((rule) => rule.resource === "/home/proj/**" && rule.effect === "deny"))
  assert.ok(rules.some((rule) => rule.resource === "/home/proj/worktrees/app/T-1/**" && rule.effect === "allow"))
})

test("A: a delegated pr-creator session is locked with its -pr report allowed", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  await h.start(await h.delegate("pr-creator", "[pr] T-1"))
  const rules = h.world.updates.at(-1).permissions
  const allowed = rules.filter((rule) => rule.action === "edit" && rule.effect === "allow" && rule.resource.includes("/reports/"))
  assert.equal(allowed.length, 1)
  assert.match(allowed[0].resource, /reports\/T-1-pr\.md$/)
  assert.ok(rules.some((rule) => rule.resource === `${h.home}/**` && rule.effect === "deny"))
})

test("B: leftoverDirtyFiles returns structured entries", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const worktree = path.join(h.home, "worktrees/app/T-1")
  await writeFile(path.join(worktree, "a.ts"), "export const a = 1\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "a")
  await writeFile(path.join(worktree, "a.ts"), "export const a = 2\n")
  await writeFile(path.join(worktree, "new file.txt"), "x")
  const branch = git(worktree, "rev-parse", "--abbrev-ref", "HEAD").toString().trim()
  await rm(path.join(h.app, ".git/worktrees", "T-1"), { recursive: true, force: true })
  const entries = await leftoverDirtyFiles({ path: worktree, clone: h.app, branch })
  const sorted = [...entries].sort((x, y) => x.path.localeCompare(y.path))
  assert.deepEqual(sorted, [{ path: "a.ts", status: "M" }, { path: "new file.txt", status: "??" }])
})

const store = (h) => openStore(h.home, h.stateDir)

test("D: session_start with a slug moves the chat pointer; the chat may switch between open sessions", async () => {
  const h = await fullHost()
  await h.sessionStart({ slug: "one", session: "ses_a" })
  await h.sessionStart({ slug: "two", session: "ses_a" })
  assert.equal(dbGetPointer(store(h).openDb(), "ses_a"), "two")
  assert.equal((await findSessionDoc(store(h), "ses_a")).session, "two")
  const back = await h.docResume({ slug: "one", session: "ses_a" })
  assert.match(back, /Resumed session one/)
  assert.equal((await findSessionDoc(store(h), "ses_a")).session, "one")
  // Resume without a slug keeps the pointer.
  assert.match(await h.docResume({ session: "ses_a" }), /Already on session one/)
})

test("E: chat ids are not stored as session lookup keys", async () => {
  const h = await fullHost()
  await h.sessionStart({ slug: "one", session: "ses_a" })
  await h.sessionStart({ slug: "one", session: "ses_b" })
  const row = dbGetSession(store(h).openDb(), "one")
  assert.deepEqual(row.chats, [])
  // A chat resolves through its pointer; an unknown chat resolves to nothing.
  assert.equal((await findSessionDoc(store(h), "ses_b")).session, "one")
  assert.equal(await findSessionDoc(store(h), "ses_none"), undefined)
})

test("E: stored attachments migrate to pointers on load, last attached session per chat wins", async () => {
  const h = await fullHost()
  const s = store(h)
  const base = { title: "t", status: "open", decisions: [], checklist: [], specSeam: false, updated: "2026-01-01T00:00:00.000Z" }
  const db = s.openDb()
  dbSaveSession(db, { ...base, session: "old", slug: "old", chats: ["ses_x"] })
  dbSaveSession(db, { ...base, session: "new", slug: "new", chats: ["ses_x", "ses_y"], updated: "2026-02-01T00:00:00.000Z" })
  const reopened = openStore(h.home, h.stateDir)
  const fresh = reopened.openDb()
  assert.equal(dbGetPointer(fresh, "ses_x"), "new")
  assert.equal(dbGetPointer(fresh, "ses_y"), "new")
  assert.deepEqual(dbGetSession(fresh, "old").chats, [])
  assert.equal((await findSessionDoc(reopened, "ses_x")).session, "new")
})

test("F: task-bound tools resolve the session from the task record, not the chat pointer", async () => {
  const h = await fullHost()
  await h.sessionStart({ slug: "home-sess", session: "ses_parent" })
  await h.doc("T-1")
  await h.sessionStart({ slug: "elsewhere", session: "ses_parent" })
  assert.equal((await findSessionDoc(store(h), "ses_parent")).session, "elsewhere")
  const task = await h.getTask("T-1")
  assert.equal(task.sessionKey, "h-doc")
})

test("A: the [pr] handoff report path equals the lock's allowed path and differs from the dry-run draft", async () => {
  const h = await fullHost()
  await h.doc("T-1")
  await h.worktree({ task: "T-1", repo: "app" })
  const sent = await h.delegate("pr-creator", "[pr] T-1")
  await h.start(sent)
  const rules = h.world.updates.at(-1).permissions
  const allowed = rules.find((rule) => rule.action === "edit" && rule.effect === "allow" && rule.resource.includes("/reports/")).resource
  assert.ok(sent.prompt.includes(allowed), `handoff should name ${allowed}`)
  const draft = await h.located("reports/T-1-pr-draft.md").catch(() => "")
  assert.notEqual(allowed, draft)
  assert.match(allowed, /T-1-pr\.md$/)
})
