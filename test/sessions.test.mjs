// Session brief store and brief_ensure: one brief per chief OpenCode session.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { ensureHome } from "../src/init/command.ts"
import {
  ensureSessionBrief,
  isBriefSlug,
  isSessionId,
  loadSessionBrief,
  parseSessionBrief,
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

test("isBriefSlug accepts durable human ids", () => {
  assert.equal(isBriefSlug("ope-sprint-14"), true)
  assert.equal(isBriefSlug("Sprint"), false)
  assert.equal(isBriefSlug("ses_abc"), false)
})

test("parseSessionBrief reads front matter, headings and ## Tasks checklist", () => {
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

  const brief = parseSessionBrief("ses_1", text)
  assert.equal(brief.session, "ses_1")
  assert.deepEqual(brief.sessions, ["ses_1"])
  assert.equal(brief.slug, undefined)
  assert.equal(brief.title, "Invoice sprint")
  assert.equal(brief.status, "open")
  assert.equal(brief.goal, "fix rounding.")
  assert.equal(brief.scope, "tax helpers only")
  assert.equal(brief.doneWhen, "all checklist tasks closed")
  assert.equal(brief.tasks.length, 2)
  assert.equal(brief.tasks[0].id, "billing-fix-invoice")
  assert.equal(brief.tasks[0].open, true)
  assert.equal(brief.tasks[0].doneWhen, "`npm test -- invoice`")
  assert.match(brief.tasks[0].ac ?? "", /round half-up/)
  assert.equal(brief.tasks[1].open, false)
  assert.equal(brief.tasks[1].status, "done")
})

test("tasksOf returns [] when ## Tasks is absent", () => {
  assert.deepEqual(tasksOf("# Only\nGoal: x\n"), [])
})

test("parseSessionBrief reads ## Decisions and an optional grill mark", () => {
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

  const brief = parseSessionBrief("ses_dec", text)
  assert.equal(brief.grill, "confirmed")
  assert.equal(brief.grillReason, "user confirmed the shared understanding")
  assert.equal(brief.decisions.length, 2)
  assert.equal(brief.decisions[0].n, 1)
  assert.equal(brief.decisions[0].question, "Which store holds invoices")
  assert.equal(brief.decisions[0].answer, "SQLite")
  assert.equal(brief.decisions[0].date, "2026-12-12")
  assert.equal(brief.tasks[0].id, "billing-fix-invoice")
  assert.deepEqual(decisionsOf("# Only\nGoal: x\n"), [])
})

test("brief_decide appends a decision and brief_decide grill writes the mark", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Decide sprint", session: "ses_decide" })
  await assert.rejects(
    () => h.briefGrill({ session: "ses_decide", status: "confirmed" }),
    /nothing to decide/,
  )
  const decided = await h.briefDecide({
    session: "ses_decide",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  assert.match(decided, /D1: Which store holds invoices\. SQLite\. 2026-12-12\./)
  const confirmed = await h.briefGrill({ session: "ses_decide", status: "confirmed" })
  assert.match(confirmed, /grill is confirmed/)
  const text = await readFile(await h.located("sessions/ses_decide.md"), "utf8")
  assert.match(text, /^grill: confirmed$/m)
  assert.match(text, /^## Decisions$/m)
  assert.match(text, /^D1: Which store holds invoices\. SQLite\. 2026-12-12\.$/m)

  await h.briefEnsure({ title: "Skip sprint", session: "ses_skip" })
  await assert.rejects(
    () => h.briefGrill({ session: "ses_skip", status: "skipped" }),
    /requires a one-line reason/,
  )
  const skipped = await h.briefGrill({
    session: "ses_skip",
    status: "skipped",
    reason: "single known fix",
  })
  assert.match(skipped, /grill is skipped/)
  assert.match(await readFile(await h.located("sessions/ses_skip.md"), "utf8"), /^grill: skipped$/m)

  await h.briefEnsure({ title: "Empty confirm", session: "ses_empty" })
  const empty = await h.briefGrill({
    session: "ses_empty",
    status: "confirmed",
    reason: "the user confirmed there was nothing to decide",
  })
  assert.match(empty, /grill is confirmed/)
})

test("task_open still succeeds before a grill mark", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "No gate", session: "ses_nogate" })
  const out = await h.open({
    title: "Still open",
    task: "still-open",
    session: "ses_nogate",
    doneWhen: "`npm test`",
    ac: "WHEN opened, the task SHALL exist.",
  })
  assert.match(out, /Opened still-open/)
})

test("ensureSessionBrief creates once and reloads the same file", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-session-brief-"))
  await mkdir(path.join(home, ".chief"), { recursive: true })
  const store = openStore(home, ".chief")
  const first = await ensureSessionBrief(store, "ses_test1", { title: "Sprint A" })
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
  // Empty headings must not capture the next line (mangled briefs).
  assert.doesNotMatch(text, /^Goal: Pointers:/m)
  assert.doesNotMatch(text, /^Scope: ## Tasks/m)

  const second = await ensureSessionBrief(store, "ses_test1", { title: "Other" })
  assert.equal(second.created, false)
  assert.equal(second.title, "Sprint A")
  const loaded = await loadSessionBrief(store, "ses_test1")
  assert.equal(loaded?.title, "Sprint A")
  assert.equal(loaded?.status, "open")
  assert.equal(loaded?.goal, undefined)
  assert.equal(loaded?.scope, undefined)
  const again = await readFile(first.path, "utf8")
  assert.match(again, /^Goal:$/m)
  assert.match(again, /^Scope:$/m)
  assert.doesNotMatch(again, /^Goal: Pointers:/m)
})

test("brief_ensure tool writes a valid brief that survives reload", async () => {
  const h = await fullHost()
  const created = await h.briefEnsure({ title: "Fresh setup", session: "ses_fresh" })
  assert.match(created, /Created session brief ses_fresh/)
  const text = await readFile(await h.located("sessions/ses_fresh.md"), "utf8")
  assert.match(text, /^# Fresh setup$/m)
  assert.match(text, /^Goal:$/m)
  assert.match(text, /^Pointers:$/m)
  assert.match(text, /^Ruled out:$/m)
  assert.match(text, /^Scope:$/m)
  assert.match(text, /<!-- chief:tasks:begin -->[\s\S]*<!-- chief:tasks:end -->/)
  assert.doesNotMatch(text, /^Goal: Pointers:/m)
  await h.briefEnsure({ session: "ses_fresh" })
  const reloaded = await readFile(await h.located("sessions/ses_fresh.md"), "utf8")
  assert.match(reloaded, /^Goal:$/m)
  assert.doesNotMatch(reloaded, /^Scope: ## Tasks/m)
})

test("brief_ensure tool is idempotent and uses session from input or context", async () => {
  const h = await fullHost()
  assert.ok(h.tools.brief_ensure)
  const created = await h.briefEnsure({ title: "Board work", session: "ses_chief" })
  assert.match(created, /Created session brief ses_chief/)
  const again = await h.briefEnsure({ title: "Ignored", session: "ses_chief" })
  assert.match(again, /Session brief ses_chief already available/)
  const viaContext = await h.tools.brief_ensure.execute({ title: "From context" }, { sessionID: "ses_ctx" })
  assert.match(viaContext.content, /Created session brief ses_ctx/)
  await assert.rejects(
    () => h.tools.brief_ensure.execute({}),
    /No OpenCode session id/,
  )
})

test("brief_ensure with slug creates a durable brief; a second OpenCode session attaches", async () => {
  const h = await fullHost()
  const created = await h.briefEnsure({
    title: "Invoice sprint",
    slug: "ope-sprint-14",
    session: "ses_a",
  })
  assert.match(created, /Created session brief ope-sprint-14/)
  assert.match(created, /Slug: ope-sprint-14/)

  const store = openStore(h.home, h.stateDir)
  const text = await readFile(store.file("sessions", "ope-sprint-14", "brief.md"), "utf8")
  assert.match(text, /^session: ope-sprint-14$/m)
  assert.match(text, /^slug: ope-sprint-14$/m)
  assert.match(text, /^sessions: ses_a$/m)

  const attached = await h.briefEnsure({ slug: "ope-sprint-14", session: "ses_b" })
  assert.match(attached, /Attached this chief session to brief ope-sprint-14/)
  assert.match(attached, /ses_a, ses_b/)
  const again = await readFile(store.file("sessions", "ope-sprint-14", "brief.md"), "utf8")
  assert.match(again, /^sessions: ses_a, ses_b$/m)
})

test("brief_ensure resume attaches to the latest open brief or a named slug", async () => {
  const h = await fullHost()
  assert.ok(!h.tools.brief_resume)
  await assert.rejects(
    () => h.briefResume({ session: "ses_lonely" }),
    /No open session brief to resume/,
  )
  await h.briefEnsure({ title: "First", slug: "sprint-a", session: "ses_old" })
  // Ensure a later `updated` stamp than sprint-a (same-ms creates are host-dependent).
  await new Promise((resolve) => setTimeout(resolve, 5))
  await h.briefEnsure({ title: "Second", slug: "sprint-b", session: "ses_mid" })
  const latest = await h.briefResume({ session: "ses_new" })
  assert.match(latest, /Resumed session brief sprint-b/)
  const bySlug = await h.briefResume({ slug: "sprint-a", session: "ses_other" })
  assert.match(bySlug, /Resumed session brief sprint-a/)
  await h.open({ title: "Across chats", task: "across-chats", session: "ses_other", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  assert.match(await h.taskFile("across-chats"), /^brief_session: sprint-a$/m)
})

test("ensureHome writes sessions/_template.md", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-session-init-"))
  await mkdir(home, { recursive: true })
  const { writeFile } = await import("node:fs/promises")
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const store = openStore(home, stateDirOf(resolveConfig(undefined)))
  await ensureHome(home, store, resolveConfig({ paths: { stateDir: store.stateDir } }))
  const template = await readFile(path.join(home, store.stateDir, "sessions", "_template.md"), "utf8")
  assert.match(template, /brief_ensure/)
  assert.match(template, /## Tasks/)
  assert.match(template, /## Decisions/)
  assert.match(template, /brief_decide/)
})
