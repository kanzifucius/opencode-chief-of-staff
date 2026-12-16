// Session store and session_start: one doc per chief OpenCode session.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { ensureHome } from "../src/init/command.ts"
import {
  ensureSessionDoc,
  isDocSlug,
  isSessionId,
  loadSessionDoc,
  parseSessionDoc,
  tasksOf,
  decisionsOf,
} from "../src/store/sessions.ts"
import { openStore } from "../src/store/paths.ts"
import { fullHost } from "./harness.mjs"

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

test("parseSessionDoc reads front matter, headings and ## Tasks checklist", () => {
  const text = `---
session: ses_1
title: Invoice sprint
status: open
updated: 2026-01-01T00:00:00.000Z
---

# Invoice sprint
Goal: fix rounding.
Pointers: wiki/billing.md
Ruled out: float maths
Scope: tax helpers only
Done when: all checklist tasks closed

## Tasks
- [ ] \`billing-fix-invoice\` — Fix invoice rounding
  Done when: \`npm test -- invoice\`
  AC: WHEN amount has >2 decimals, the service SHALL round half-up to cents.
- [x] \`ope-10-readable-names\` — Names
  status: done
`

  const doc = parseSessionDoc("ses_1", text)
  assert.equal(doc.session, "ses_1")
  assert.deepEqual(doc.sessions, ["ses_1"])
  assert.equal(doc.slug, undefined)
  assert.equal(doc.title, "Invoice sprint")
  assert.equal(doc.status, "open")
  assert.equal(doc.goal, "fix rounding.")
  assert.equal(doc.scope, "tax helpers only")
  assert.equal(doc.doneWhen, "all checklist tasks closed")
  assert.equal(doc.tasks.length, 2)
  assert.equal(doc.tasks[0].id, "billing-fix-invoice")
  assert.equal(doc.tasks[0].open, true)
  assert.equal(doc.tasks[0].doneWhen, "`npm test -- invoice`")
  assert.match(doc.tasks[0].ac ?? "", /round half-up/)
  assert.equal(doc.tasks[1].open, false)
  assert.equal(doc.tasks[1].status, "done")
})

test("tasksOf returns [] when ## Tasks is absent", () => {
  assert.deepEqual(tasksOf("# Only\nGoal: x\n"), [])
})

test("parseSessionDoc reads ## Decisions and an optional grill mark", () => {
  const text = `---
session: ses_dec
title: Grill sprint
status: open
grill: confirmed
grill_reason: user confirmed the shared understanding
updated: 2026-01-01T00:00:00.000Z
---

# Grill sprint
Goal: settle the store
Scope: billing only

## Decisions
D1: Which store holds invoices. SQLite. 2026-12-12.
D2: Who owns retries. The worker. 2026-12-12.

## Tasks
- [ ] \`billing-fix-invoice\` — Fix invoice rounding
`

  const doc = parseSessionDoc("ses_dec", text)
  assert.equal(doc.grill, "confirmed")
  assert.equal(doc.grillReason, "user confirmed the shared understanding")
  assert.equal(doc.decisions.length, 2)
  assert.equal(doc.decisions[0].n, 1)
  assert.equal(doc.decisions[0].question, "Which store holds invoices")
  assert.equal(doc.decisions[0].answer, "SQLite")
  assert.equal(doc.decisions[0].date, "2026-12-12")
  assert.equal(doc.tasks[0].id, "billing-fix-invoice")
  assert.deepEqual(decisionsOf("# Only\nGoal: x\n"), [])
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
  assert.match(text, /^grill: confirmed$/m)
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
  assert.match(await readFile(await h.located("sessions/ses_skip.md"), "utf8"), /^grill: skipped$/m)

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
  assert.match(text, /^session: ses_test1$/m)
  assert.match(text, /^status: open$/m)
  assert.match(text, /^## Tasks$/m)
  assert.match(text, /^Goal:$/m)
  assert.match(text, /^Scope:$/m)
  assert.match(text, /<!-- chief:tasks:begin -->/)
  assert.match(text, /<!-- chief:tasks:end -->/)
  // Empty headings must not capture the next line (mangled docs).
  assert.doesNotMatch(text, /^Goal: Pointers:/m)
  assert.doesNotMatch(text, /^Scope: ## Tasks/m)

  const second = await ensureSessionDoc(store, "ses_test1", { title: "Other" })
  assert.equal(second.created, false)
  assert.equal(second.title, "Sprint A")
  const loaded = await loadSessionDoc(store, "ses_test1")
  assert.equal(loaded?.title, "Sprint A")
  assert.equal(loaded?.status, "open")
  assert.equal(loaded?.goal, undefined)
  assert.equal(loaded?.scope, undefined)
  const again = await readFile(first.path, "utf8")
  assert.match(again, /^Goal:$/m)
  assert.match(again, /^Scope:$/m)
  assert.doesNotMatch(again, /^Goal: Pointers:/m)
})

test("session_start tool writes a valid doc that survives reload", async () => {
  const h = await fullHost()
  const created = await h.sessionStart({ title: "Fresh setup", session: "ses_fresh" })
  assert.match(created, /Created session ses_fresh/)
  const text = await readFile(await h.located("sessions/ses_fresh.md"), "utf8")
  assert.match(text, /^# Fresh setup$/m)
  assert.match(text, /^Goal:$/m)
  assert.match(text, /^Pointers:$/m)
  assert.match(text, /^Ruled out:$/m)
  assert.match(text, /^Scope:$/m)
  assert.match(text, /<!-- chief:tasks:begin -->[\s\S]*<!-- chief:tasks:end -->/)
  assert.doesNotMatch(text, /^Goal: Pointers:/m)
  await h.sessionStart({ session: "ses_fresh" })
  const reloaded = await readFile(await h.located("sessions/ses_fresh.md"), "utf8")
  assert.match(reloaded, /^Goal:$/m)
  assert.doesNotMatch(reloaded, /^Scope: ## Tasks/m)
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
  const text = await readFile(store.file("sessions", "ope-sprint-14", "doc.md"), "utf8")
  assert.match(text, /^session: ope-sprint-14$/m)
  assert.match(text, /^slug: ope-sprint-14$/m)
  assert.match(text, /^sessions: ses_a$/m)

  const attached = await h.sessionStart({ slug: "ope-sprint-14", session: "ses_b" })
  assert.match(attached, /Attached this chief session to doc ope-sprint-14/)
  assert.match(attached, /ses_a, ses_b/)
  const again = await readFile(store.file("sessions", "ope-sprint-14", "doc.md"), "utf8")
  assert.match(again, /^sessions: ses_a, ses_b$/m)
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
