// session_close carries settled decisions and terms into the wiki.
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { git } from "./harness.mjs"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { fullHost } from "./harness.mjs"

const done = {
  doneWhen: "`true`",
  ac: "WHEN the task is done, the system SHALL pass its checks.",
}

async function closedTask(h, session, task) {
  await h.open({ title: "Wiki item", task, session, ...done })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, task, { status: "done", findings: "none", review: "finished", verify: "pass", sessionKey: session, prUrl: `https://example.test/pr/${task}` })
  await h.close({ task, outcome: "Shipped" })
  return store
}

test("session_close writes dated decisions and skips a second copy", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Wiki sprint", session: "ses_wiki" })
  await h.sessionDecide({
    session: "ses_wiki",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  const store = await closedTask(h, "ses_wiki", "wiki-item")
  assert.equal(existsSync(path.join(h.home, "wiki/closed-tasks.md")), false)
  const out = await h.sessionClose({ session: "ses_wiki" })
  assert.match(out, /Archived session ses_wiki/)
  assert.match(out, /wiki\/decisions\.md/)
  const closedTasks = await readFile(path.join(h.home, "wiki/closed-tasks.md"), "utf8")
  assert.match(closedTasks, /^# Closed tasks/m)
  assert.match(closedTasks, /^## Wiki sprint — \d{4}-\d{2}-\d{2} <!-- chief:session:ses_wiki -->$/m)
  assert.match(closedTasks, /^- wiki-item Wiki item — Shipped\. Done when: `true`\. PR: https:\/\/example\.test\/pr\/wiki-item$/m)
  const decisions = await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")
  assert.match(decisions, /^# Decisions/m)
  assert.match(decisions, /^- 2026-12-12 — ses_wiki D1: Which store holds invoices\. SQLite\.$/m)
  assert.doesNotMatch(decisions, /@/)
  const again = await h.sessionClose({ session: "ses_wiki" })
  assert.match(again, /already closed/)
  const twice = await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")
  assert.equal(twice, decisions)
  assert.equal((twice.match(/ses_wiki D1:/g) || []).length, 1)
  assert.equal((await readFile(path.join(h.home, "wiki/closed-tasks.md"), "utf8")), closedTasks)
  assert.equal(store.home, h.home)
})

test("session_close writes only closed tasks when the doc has no decisions or terms", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Empty wiki", session: "ses_empty_wiki" })
  await closedTask(h, "ses_empty_wiki", "empty-item")
  const out = await h.sessionClose({ session: "ses_empty_wiki" })
  assert.match(out, /Archived session ses_empty_wiki/)
  assert.match(out, /Wiki: wiki\/closed-tasks\.md/)
  assert.equal(existsSync(path.join(h.home, "wiki/decisions.md")), false)
  assert.equal(existsSync(path.join(h.home, "wiki/GLOSSARY.md")), false)
})

test("session_close copies ## Terms and leaves the rest of the doc out of the wiki", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Terms sprint", session: "ses_terms" })
  await h.sessionDecide({
    session: "ses_terms",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  const raw = await readFile(await h.located("sessions/ses_terms.md"), "utf8")
  await h.putState(
    "sessions/ses_terms.md",
    raw.replace(
      /^## Decisions$/m,
      "## Terms\nInvoice: a bill issued to a customer. 2026-12-11.\n\n## Decisions",
    ).replace(/^## Problem$/m, "## Problem\nnever copy this transcript sentence into the wiki"),
  )
  await closedTask(h, "ses_terms", "terms-item")
  await h.sessionClose({ session: "ses_terms" })
  const terms = await readFile(path.join(h.home, "wiki/GLOSSARY.md"), "utf8")
  assert.match(terms, /^# Glossary/m)
  assert.match(terms, /^- 2026-12-11 — ses_terms Invoice: a bill issued to a customer\.$/m)
  const wiki = `${terms}\n${await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")}`
  assert.doesNotMatch(wiki, /never copy this transcript/)
  assert.doesNotMatch(wiki, /Problem/)
})

test("a code claim cites the merged task commit", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Cite sprint", session: "ses_cite" })
  await h.sessionDecide({
    session: "ses_cite",
    question: "Where does the invoice live",
    answer: "src/invoice.ts",
    date: "2026-12-13",
  })
  await h.open({ title: "Cite item", task: "cite-item", session: "ses_cite", ...done })
  await h.worktree({ task: "cite-item", repo: "app" })
  const worktree = path.join(h.home, "worktrees/app/cite-item")
  await writeFile(path.join(worktree, "src/invoice.ts"), "export const rounded = true\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "round the invoice")
  const sha = git(worktree, "rev-parse", "HEAD")
  git(h.app, "merge", "-q", "--no-ff", "task/cite-item")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "cite-item", { status: "done", findings: "none", review: "finished", verify: "pass", sessionKey: "ses_cite" })
  await h.close({ task: "cite-item", outcome: "Shipped" })
  await h.sessionClose({ session: "ses_cite" })
  const decisions = await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")
  assert.match(decisions, new RegExp(`Where does the invoice live\\. src/invoice\\.ts\\. app@${sha}`))
})

test("session_close writes closed tasks once per session, with the PR url, and skips an empty session", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "PR sprint", session: "ses_pr_tasks" })
  const store = await closedTask(h, "ses_pr_tasks", "pr-item")
  await h.sessionStart({ title: "Nothing closed", session: "ses_none" })
  await h.sessionClose({ session: "ses_none" })
  assert.equal(existsSync(path.join(h.home, "wiki/closed-tasks.md")), false)
  await h.sessionClose({ session: "ses_pr_tasks" })
  const text = await readFile(path.join(h.home, "wiki/closed-tasks.md"), "utf8")
  assert.equal((text.match(/ses_pr_tasks/g) || []).length, 1)
  assert.match(text, /PR: https:\/\/example\.test\/pr\/pr-item/)
  assert.equal(store.home, h.home)
})

test("session_close writes decisions under a custom wiki path", async () => {
  const h = await fullHost({ wikiPath: "docs/wiki" })
  await h.sessionStart({ title: "Custom wiki", session: "ses_custom_wiki" })
  await h.sessionDecide({
    session: "ses_custom_wiki",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  await closedTask(h, "ses_custom_wiki", "custom-item")
  const out = await h.sessionClose({ session: "ses_custom_wiki" })
  assert.match(out, /docs\/wiki\/decisions\.md/)
  assert.match(
    await readFile(path.join(h.home, "docs/wiki/decisions.md"), "utf8"),
    /ses_custom_wiki D1: Which store holds invoices\. SQLite\./,
  )
  assert.equal(existsSync(path.join(h.home, "wiki/decisions.md")), false)
})

test("session_decide writes a term to GLOSSARY.md and an ADR during the grill, and close does not repeat them", async () => {
  const h = await fullHost()
  await h.sessionStart({ title: "Grill writes", session: "ses_grill_wiki" })
  const out = await h.sessionDecide({
    session: "ses_grill_wiki",
    question: "Which store holds invoices",
    answer: "SQLite, because one file keeps backups simple",
    date: "2026-12-14",
    term: "Invoice",
    definition: "A bill issued to a customer.",
    adr: true,
  })
  assert.match(out, /wiki\/GLOSSARY\.md/)
  assert.match(out, /wiki\/adr\/0001-which-store-holds-invoices\.md/)
  const glossary = await readFile(path.join(h.home, "wiki/GLOSSARY.md"), "utf8")
  assert.match(glossary, /^# Glossary/m)
  assert.match(glossary, /ses_grill_wiki Invoice: A bill issued to a customer\./)
  const adr = await readFile(path.join(h.home, "wiki/adr/0001-which-store-holds-invoices.md"), "utf8")
  assert.match(adr, /^# Which store holds invoices$/m)
  assert.match(adr, /Session: ses_grill_wiki D1/)
  const spec = await readFile(await h.located("sessions/ses_grill_wiki.md"), "utf8")
  assert.match(spec, /^## Terms\nInvoice: A bill issued to a customer\.$/m)
  await h.sessionDecide({ session: "ses_grill_wiki", question: "Another", answer: "Yes", adr: true })
  assert.ok(existsSync(path.join(h.home, "wiki/adr/0002-another.md")))
  await assert.rejects(() => h.sessionDecide({ session: "ses_grill_wiki", question: "q", answer: "a", term: "Only" }), /term and definition together/)
  await closedTask(h, "ses_grill_wiki", "grill-wiki-item")
  await h.sessionClose({ session: "ses_grill_wiki" })
  const after = await readFile(path.join(h.home, "wiki/GLOSSARY.md"), "utf8")
  assert.equal(after.match(/Invoice:/g).length, 1)
})
