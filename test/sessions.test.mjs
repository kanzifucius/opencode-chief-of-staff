// Session store and session_start: one doc per chief OpenCode session.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { ensureHome } from "../src/init/command.ts"
import {
  ensureSessionDoc,
  findSessionDoc,
  isDocSlug,
  isSessionId,
  loadSessionDoc,
} from "../src/store/sessions.ts"
import { openStore } from "../src/store/paths.ts"
import { dbSaveSession, dbSetPointer } from "../src/store/session-db.ts"
import { fullHost, independentStores } from "./harness.mjs"

test("isSessionId rejects empty and path-unsafe ids", () => {
  assert.equal(isSessionId("ses_abc"), true)
  assert.equal(isSessionId("chief"), true)
  assert.equal(isSessionId(""), false)
  assert.equal(isSessionId("../x"), false)
  assert.equal(isSessionId("a/b"), false)
  assert.equal(isSessionId("_template"), false)
})

test("isDocSlug accepts durable human ids", () => {
  assert.equal(isDocSlug("ope-sprint-14"), true)
  assert.equal(isDocSlug("Sprint"), false)
  assert.equal(isDocSlug("ses_abc"), false)
})

test("session state comes from the sessions table; spec.md front matter is never read back", async () => {
  const { left: store } = await independentStores()
  dbSaveSession(store.openDb(), { session: "ses_dec", chats: [], slug: "grill-sprint", title: "Grill sprint",
    status: "open", grill: "confirmed", grillReason: "user confirmed", specSeam: true,
    decisions: [{ n: 1, question: "Which store", answer: "SQLite", date: "2026-12-12" }],
    checklist: [{ id: "billing-fix-invoice", title: "Fix", open: true }], updated: "2026-01-01T00:00:00.000Z" })
  dbSetPointer(store.openDb(), "ses_other", "ses_dec")
  // A forged front matter and checklist in the view change nothing.
  await mkdir(store.file("sessions", "ses_dec"), { recursive: true })
  await writeFile(store.file("sessions", "ses_dec", "spec.md"),
    "---\nstatus: closed\ngrill: skipped\n---\n# Grill sprint\n\n## Problem\nsettle the store\n\n## Solution\nbilling only\n\n## Decisions\nD9: Forged. Yes. 2026-01-01.\n")
  for (const ref of ["ses_dec", "grill-sprint", "ses_other"]) {
    const doc = await findSessionDoc(store, ref)
    assert.equal(doc.session, "ses_dec")
    assert.equal(doc.status, "open")
    assert.equal(doc.grill, "confirmed")
    assert.equal(doc.grillReason, "user confirmed")
    assert.deepEqual(doc.decisions.map((d) => d.n), [1])
    assert.deepEqual(doc.tasks.map((t) => t.id), ["billing-fix-invoice"])
    assert.equal(doc.specSeam, true)
    assert.equal(doc.problem, "settle the store")
    assert.equal(doc.solution, "billing only")
  }
})

test("session_decide appends a decision and session_decide grill writes the mark", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Decide sprint", session: "ses_decide" })
  await assert.rejects(
    () => h.docGrill({ session: "ses_decide", status: "confirmed" }),
    /nothing to decide/,
  )
  const decided = await h.sessionDecide({
    session: "ses_decide",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  assert.match(decided, /D1: Which store holds invoices\. SQLite\. 2026-12-12\./)
  const confirmed = await h.docGrill({ session: "ses_decide", status: "confirmed" })
  assert.match(confirmed, /grill is confirmed/)
  const text = await readFile(await h.located("sessions/ses_decide.md"), "utf8")
  const row = await findSessionDoc(openStore(h.home, h.stateDir), "ses_decide")
  assert.equal(row.grill, "confirmed")
  assert.doesNotMatch(text, /^grill:/m)
  assert.match(text, /^## Decisions$/m)
  assert.match(text, /^D1: Which store holds invoices\. SQLite\. 2026-12-12\.$/m)

  await h.sessionStart({ title: "Skip sprint", session: "ses_skip" })
  await assert.rejects(
    () => h.docGrill({ session: "ses_skip", status: "skipped" }),
    /requires a one-line reason/,
  )
  const skipped = await h.docGrill({
    session: "ses_skip",
    status: "skipped",
    reason: "single known fix",
  })
  assert.match(skipped, /grill is skipped/)
  assert.equal((await findSessionDoc(openStore(h.home, h.stateDir), "ses_skip")).grill, "skipped")

  await h.sessionStart({ title: "Empty confirm", session: "ses_empty" })
  const empty = await h.docGrill({
    session: "ses_empty",
    status: "confirmed",
    reason: "the user confirmed there was nothing to decide",
  })
  assert.match(empty, /grill is confirmed/)
})

test("task_open still succeeds before a grill mark", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "No gate", session: "ses_nogate" })
  const out = await h.open({
    title: "Still open",
    task: "still-open",
    session: "ses_nogate",
    doneWhen: "`npm test`",
    ac: "WHEN opened, the task SHALL exist.",
  })
  assert.match(out, /Opened still-open/)
})

test("ensureSessionDoc creates once and reloads the same file", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-session-doc-"))
  await mkdir(path.join(home, ".chief"), { recursive: true })
  const store = openStore(home, ".chief")
  const first = await ensureSessionDoc(store, "ses_test1", { title: "Sprint A" })
  assert.equal(first.created, true)
  assert.equal(first.title, "Sprint A")
  const text = await readFile(first.path, "utf8")
  assert.doesNotMatch(text, /^---/m)
  assert.equal((await findSessionDoc(store, "ses_test1")).status, "open")
  assert.match(text, /^## Tasks$/m)
  assert.match(text, /^## Problem$/m)
  assert.match(text, /^## Solution$/m)
  assert.match(text, /<!-- chief:tasks:begin -->/)
  assert.match(text, /<!-- chief:tasks:end -->/)
  // Empty sections must not capture the next heading.
  assert.doesNotMatch(text, /^## Problem\n## Solution/m)

  const second = await ensureSessionDoc(store, "ses_test1", { title: "Other" })
  assert.equal(second.created, false)
  assert.equal(second.title, "Sprint A")
  const loaded = await loadSessionDoc(store, "ses_test1")
  assert.equal(loaded?.title, "Sprint A")
  assert.equal(loaded?.status, "open")
  assert.equal(loaded?.problem, undefined)
  assert.equal(loaded?.solution, undefined)
  const again = await readFile(first.path, "utf8")
  assert.match(again, /^## Problem$/m)
  assert.match(again, /^## Solution$/m)
})

test("session_start tool writes a valid doc that survives reload", async () => {
  const h = await fullHost()
  const created = await h.sessionStart({ title: "Fresh setup", session: "ses_fresh" })
  assert.match(created, /Created session ses_fresh/)
  const text = await readFile(await h.located("sessions/ses_fresh.md"), "utf8")
  assert.match(text, /^# Fresh setup$/m)
  assert.match(text, /^## Problem$/m)
  assert.match(text, /^## Solution$/m)
  assert.doesNotMatch(text, /^Pointers:/m)
  assert.match(text, /<!-- chief:tasks:begin -->[\s\S]*<!-- chief:tasks:end -->/)
  await h.sessionStart({ session: "ses_fresh", problem: "Fill me", solution: "Only here" })
  const reloaded = await readFile(await h.located("sessions/ses_fresh.md"), "utf8")
  assert.match(reloaded, /^## Problem\nFill me$/m)
  assert.match(reloaded, /^## Solution\nOnly here$/m)
  await h.sessionStart({ session: "ses_fresh", problem: "Never overwritten" })
  assert.doesNotMatch(await readFile(await h.located("sessions/ses_fresh.md"), "utf8"), /Never overwritten/)
})

test("session_start tool is idempotent and uses session from input or context", async () => {
  const h = await fullHost()
  assert.ok(h.tools.session_start)
  const created = await h.sessionStart({ title: "Board work", session: "ses_chief" })
  assert.match(created, /Created session ses_chief/)
  const again = await h.sessionStart({ title: "Ignored", session: "ses_chief" })
  assert.match(again, /Session ses_chief already available/)
  const viaContext = await h.tools.session_start.execute({ title: "From context" }, { sessionID: "ses_ctx" })
  assert.match(viaContext.content, /Created session ses_ctx/)
  await assert.rejects(
    () => h.tools.session_start.execute({}),
    /No OpenCode session id/,
  )
})

test("session_start with slug creates a durable doc; a second OpenCode session attaches", async () => {
  const h = await fullHost()
  const created = await h.sessionStart({
    title: "Invoice sprint",
    slug: "ope-sprint-14",
    session: "ses_a",
  })
  assert.match(created, /Created session ope-sprint-14/)
  assert.match(created, /Slug: ope-sprint-14/)

  const store = openStore(h.home, h.stateDir)
  const text = await readFile(store.file("sessions", "ope-sprint-14", "spec.md"), "utf8")
  assert.doesNotMatch(text, /^---/m)
  const row = await findSessionDoc(store, "ope-sprint-14")
  assert.equal(row.slug, "ope-sprint-14")
  assert.deepEqual(row.sessions, ["ses_a"])

  const attached = await h.sessionStart({ slug: "ope-sprint-14", session: "ses_b" })
  assert.match(attached, /Attached this chief session to session ope-sprint-14/)
  assert.match(attached, /ses_a, ses_b/)
  assert.deepEqual((await findSessionDoc(store, "ope-sprint-14")).sessions, ["ses_a", "ses_b"])
})

test("session_start resume attaches to the latest open doc or a named slug", async () => {
  const h = await fullHost()
  assert.ok(!h.tools.doc_resume)
  await assert.rejects(
    () => h.docResume({ session: "ses_lonely" }),
    /No open session to resume/,
  )
  await h.sessionStart({ title: "First", slug: "sprint-a", session: "ses_old" })
  // Ensure a later `updated` stamp than sprint-a (same-ms creates are host-dependent).
  await new Promise((resolve) => setTimeout(resolve, 5))
  await h.sessionStart({ title: "Second", slug: "sprint-b", session: "ses_mid" })
  const latest = await h.docResume({ session: "ses_new" })
  assert.match(latest, /Resumed session sprint-b/)
  const bySlug = await h.docResume({ slug: "sprint-a", session: "ses_other" })
  assert.match(bySlug, /Resumed session sprint-a/)
  await h.open({ title: "Across chats", task: "across-chats", session: "ses_other", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  assert.match(await h.taskFile("across-chats"), /^session_key: sprint-a$/m)
})

test("ensureHome writes sessions/_template.md", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-session-init-"))
  await mkdir(home, { recursive: true })
  const { writeFile } = await import("node:fs/promises")
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const store = openStore(home, stateDirOf(resolveConfig(undefined)))
  await ensureHome(home, store, resolveConfig({ paths: { stateDir: store.stateDir } }))
  const template = await readFile(path.join(home, store.stateDir, "sessions", "_template.md"), "utf8")
  assert.match(template, /session_start/)
  assert.match(template, /## Tasks/)
  assert.match(template, /## Decisions/)
  assert.match(template, /session_decide/)
})
