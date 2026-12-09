// Session brief store and brief_ensure: one brief per chief OpenCode session.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config.ts"
import { initHome } from "../src/init.ts"
import {
  ensureSessionBrief,
  isSessionId,
  loadSessionBrief,
  parseSessionBrief,
  tasksOf,
} from "../src/sessions.ts"
import { openStore, resolveStateDir } from "../src/state.ts"
import { fullHost } from "./harness.mjs"

test("isSessionId rejects empty and path-unsafe ids", () => {
  assert.equal(isSessionId("ses_abc"), true)
  assert.equal(isSessionId("chief"), true)
  assert.equal(isSessionId(""), false)
  assert.equal(isSessionId("../x"), false)
  assert.equal(isSessionId("a/b"), false)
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

  const second = await ensureSessionBrief(store, "ses_test1", { title: "Other" })
  assert.equal(second.created, false)
  assert.equal(second.title, "Sprint A")
  const loaded = await loadSessionBrief(store, "ses_test1")
  assert.equal(loaded?.title, "Sprint A")
  assert.equal(loaded?.status, "open")
})

test("brief_ensure tool is idempotent and uses session from input or context", async () => {
  const h = await fullHost()
  assert.ok(h.tools.brief_ensure)
  const created = await h.briefEnsure({ title: "Board work", session: "ses_chief" })
  assert.match(created, /Created session brief for ses_chief/)
  const again = await h.briefEnsure({ title: "Ignored", session: "ses_chief" })
  assert.match(again, /Session brief already exists for ses_chief/)
  const viaContext = await h.tools.brief_ensure.execute({ title: "From context" }, { sessionID: "ses_ctx" })
  assert.match(viaContext.content, /Created session brief for ses_ctx/)
  await assert.rejects(
    () => h.tools.brief_ensure.execute({}),
    /No OpenCode session id/,
  )
})

test("initHome writes sessions/_template.md", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-session-init-"))
  await mkdir(home, { recursive: true })
  const { writeFile } = await import("node:fs/promises")
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const store = openStore(home, await resolveStateDir(home, resolveConfig(undefined)))
  await initHome(store, resolveConfig({ stateDir: store.stateDir }))
  const template = await readFile(path.join(home, store.stateDir, "sessions", "_template.md"), "utf8")
  assert.match(template, /brief_ensure/)
  assert.match(template, /## Tasks/)
})
