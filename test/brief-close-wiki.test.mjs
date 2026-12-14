// brief_close carries settled decisions and terms into the wiki.
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { git } from "./harness.mjs"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

const done = {
  doneWhen: "`true`",
  ac: "WHEN the task is done, the system SHALL pass its checks.",
}

async function closedTask(h, session, task) {
  await h.open({ title: "Wiki item", task, session, ...done })
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, task, { status: "done", findings: "none", review: "finished", verify: "pass", briefSession: session })
  await h.close({ task, outcome: "Shipped" })
  return store
}

test("brief_close writes dated decisions and skips a second copy", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Wiki sprint", session: "ses_wiki" })
  await h.briefDecide({
    session: "ses_wiki",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  const store = await closedTask(h, "ses_wiki", "wiki-item")
  const closedTasks = await readFile(path.join(h.home, "wiki/closed-tasks.md"), "utf8")
  assert.match(closedTasks, /- wiki-item/)
  const out = await h.briefClose({ session: "ses_wiki" })
  assert.match(out, /Archived session brief ses_wiki/)
  assert.match(out, /wiki\/decisions\.md/)
  const decisions = await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")
  assert.match(decisions, /^# Decisions/m)
  assert.match(decisions, /^- 2026-12-12 — ses_wiki D1: Which store holds invoices\. SQLite\.$/m)
  assert.doesNotMatch(decisions, /@/)
  const again = await h.briefClose({ session: "ses_wiki" })
  assert.match(again, /already closed/)
  const twice = await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")
  assert.equal(twice, decisions)
  assert.equal((twice.match(/ses_wiki D1:/g) || []).length, 1)
  assert.equal((await readFile(path.join(h.home, "wiki/closed-tasks.md"), "utf8")), closedTasks)
  assert.equal(store.home, h.home)
})

test("brief_close skips the wiki when the brief has no decisions or terms", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Empty wiki", session: "ses_empty_wiki" })
  await closedTask(h, "ses_empty_wiki", "empty-item")
  const out = await h.briefClose({ session: "ses_empty_wiki" })
  assert.match(out, /Archived session brief ses_empty_wiki/)
  assert.doesNotMatch(out, /Wiki:/)
  assert.equal(existsSync(path.join(h.home, "wiki/decisions.md")), false)
  assert.equal(existsSync(path.join(h.home, "wiki/terms.md")), false)
})

test("brief_close copies ## Terms and leaves the rest of the brief out of the wiki", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Terms sprint", session: "ses_terms" })
  await h.briefDecide({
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
    ).replace(/^Goal:.*$/m, "Goal: never copy this transcript sentence into the wiki"),
  )
  await closedTask(h, "ses_terms", "terms-item")
  await h.briefClose({ session: "ses_terms" })
  const terms = await readFile(path.join(h.home, "wiki/terms.md"), "utf8")
  assert.match(terms, /^# Terms/m)
  assert.match(terms, /^- 2026-12-11 — ses_terms Invoice: a bill issued to a customer\.$/m)
  const wiki = `${terms}\n${await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")}`
  assert.doesNotMatch(wiki, /never copy this transcript/)
  assert.doesNotMatch(wiki, /Goal:/)
})

test("a code claim cites the merged task commit", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Cite sprint", session: "ses_cite" })
  await h.briefDecide({
    session: "ses_cite",
    question: "Where does the invoice live",
    answer: "src/invoice.ts",
    date: "2026-12-13",
  })
  await h.open({ title: "Cite item", task: "cite-item", session: "ses_cite", ...done })
  await h.size({ task: "cite-item", paths: [h.invoice] })
  await h.rate({ task: "cite-item", files: [h.invoice], cause_known: true, design_choice: false })
  await h.worktree({ task: "cite-item", repo: "app" })
  const worktree = path.join(h.home, "repos/app.wt/cite-item")
  await writeFile(path.join(worktree, "src/invoice.ts"), "export const rounded = true\n")
  git(worktree, "add", "-A")
  git(worktree, "commit", "-q", "-m", "round the invoice")
  const sha = git(worktree, "rev-parse", "HEAD")
  git(h.app, "merge", "-q", "--no-ff", "task/cite-item")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "cite-item", { status: "done", findings: "none", review: "finished", verify: "pass", briefSession: "ses_cite" })
  await h.close({ task: "cite-item", outcome: "Shipped" })
  await h.briefClose({ session: "ses_cite" })
  const decisions = await readFile(path.join(h.home, "wiki/decisions.md"), "utf8")
  assert.match(decisions, new RegExp(`Where does the invoice live\\. src/invoice\\.ts\\. app@${sha}`))
})

test("brief_close still carries decisions when close.wikiLine is off", async () => {
  const h = await fullHost({ close: { wikiLine: false } })
  await h.briefEnsure({ title: "Wiki line off", session: "ses_wiki_off" })
  await h.briefDecide({
    session: "ses_wiki_off",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  await closedTask(h, "ses_wiki_off", "wiki-off-item")
  assert.equal(existsSync(path.join(h.home, "wiki/closed-tasks.md")), false)
  await h.briefClose({ session: "ses_wiki_off" })
  assert.match(
    await readFile(path.join(h.home, "wiki/decisions.md"), "utf8"),
    /ses_wiki_off D1: Which store holds invoices\. SQLite\./,
  )
})

test("brief_close writes decisions under a custom wiki path", async () => {
  const h = await fullHost({ wikiPath: "docs/wiki" })
  await h.briefEnsure({ title: "Custom wiki", session: "ses_custom_wiki" })
  await h.briefDecide({
    session: "ses_custom_wiki",
    question: "Which store holds invoices",
    answer: "SQLite",
    date: "2026-12-12",
  })
  await closedTask(h, "ses_custom_wiki", "custom-item")
  const out = await h.briefClose({ session: "ses_custom_wiki" })
  assert.match(out, /docs\/wiki\/decisions\.md/)
  assert.match(
    await readFile(path.join(h.home, "docs/wiki/decisions.md"), "utf8"),
    /ses_custom_wiki D1: Which store holds invoices\. SQLite\./,
  )
  assert.equal(existsSync(path.join(h.home, "wiki/decisions.md")), false)
})
