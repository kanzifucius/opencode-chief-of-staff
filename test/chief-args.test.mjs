// /chief subcommand arguments: quote-aware parsing, validation before running, and id resolution.
import { openStore } from "../src/store/paths.ts"
import { listTaskHistory } from "../src/store/history.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { dbSaveSession, dbGetSession } from "../src/store/session-db.ts"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { parseArgs, resolveRef, tokenise, usageOf } from "../src/commands/args.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

async function boot(answer = {}, { interactive = true } = {}) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-args-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  const forms = []
  await plugin.setup({
    location: { directory: home },
    options: { close: { retro: false } },
    model: { list: async () => ({ data: [] }) },
    agent: { list: async () => ({ data: [] }), transform: async (edit) => edit({ update: () => {}, default: () => {} }) },
    tool: { transform: async () => {}, hook: async () => {} },
    command: { transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }) },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      update: async () => {},
      synthetic: async (input) => { synthetics.push(input) },
      form: {
        create: async (input) => {
          if (!interactive) throw new Error("no form support")
          forms.push(input)
          return { id: `frm_${forms.length}` }
        },
        get: async () => ({ state: { status: "answered", answer } }),
      },
    },
  })
  const store = openStore(home)
  await upsertTask(store, "billing-fix", { title: "Billing", status: "done", review: "finished", findings: "none", verify: "pass" })
  await upsertTask(store, "billing-refund", { title: "Refund", status: "queued" })
  await upsertTask(store, "search-index", { title: "Search", status: "queued" })
  for (const [key, slug] of [["ses_one", "ope-sprint-14"], ["ses_two", "ope-sprint-15"], ["ses_three", "other-work"]]) {
    const dir = path.join(home, ".chief", "sessions", key)
    await mkdir(dir, { recursive: true })
    dbSaveSession(store.openDb(), {
      session: key, slug, chats: [key], title: slug, status: "open", decisions: [], specSeam: false,
      checklist: [], updated: "2026-01-01T00:00:00.000Z",
    })
    await writeFile(path.join(dir, "spec.md"), `# ${slug}\n\n## Problem\n\n## Solution\n\n`)
  }
  const run = async (text) => {
    synthetics.length = 0
    await commands.chief.execute({ sessionID: "chief", prompt: { text }, delivery: "steer" })
    return synthetics.map((item) => item.text)
  }
  return { home, store, commands, synthetics, forms, run }
}

test("tokenise keeps quoted runs together", () => {
  assert.deepEqual(tokenise('close billing-fix "merged the PR" force'), ["close", "billing-fix", "merged the PR", "force"])
  assert.deepEqual(tokenise("a 'b  c' d"), ["a", "b  c", "d"])
  assert.deepEqual(tokenise('x ""'), ["x", ""])
  assert.deepEqual(tokenise("  "), [])
})

test("parseArgs validates enums, flags and extra arguments", () => {
  const args = [
    { name: "action", kind: "enum", values: ["a", "b"], aliases: { alpha: "a" } },
    { name: "task", kind: "task", required: true },
    { name: "force", kind: "flag" },
  ]
  assert.equal(usageOf("x", args), "/chief x [a|b] <task-id> [force]")
  assert.deepEqual(parseArgs("x", args, ["alpha", "t-1", "--force"]), { ok: true, values: { action: "a", task: "t-1", force: true }, missing: [] })
  assert.match(parseArgs("x", args, ["zzz", "t-1"]).error, /not a valid action[\s\S]*Valid actions: a, b[\s\S]*Nothing ran/)
  assert.match(parseArgs("x", args, ["a", "t-1", "extra"]).error, /Unexpected argument `extra`/)
  assert.match(parseArgs("x", args, ["a", "t-1", "--nope"]).error, /Unknown option `--nope`[\s\S]*Options: force/)
})

test("resolveRef prefers exact, then a unique prefix, and explains misses", () => {
  const entries = [{ id: "billing-fix" }, { id: "billing-refund" }, { id: "billing" }, { id: "search-index" }]
  assert.deepEqual(resolveRef("task", "billing", entries), { ok: true, id: "billing" })
  assert.deepEqual(resolveRef("task", "sea", entries), { ok: true, id: "search-index" })
  assert.match(resolveRef("task", "billing-", entries).message, /matches 2 tasks: `billing-fix`, `billing-refund`/)
  assert.match(resolveRef("task", "serch-index", entries).message, /No task `serch-index`; did you mean `search-index`\?/)
  assert.match(resolveRef("task", "zzzzzzzzzzzzzzzz", entries).message, /^No task `zzzzzzzzzzzzzzzz`\. Known tasks:/)
  assert.match(resolveRef("task", "x", []).message, /no tasks exist yet/)
})

const table = [
  // [subcommand, no arg, bad arg, ambiguous prefix, unknown id, valid]
  ["check", "check", "check --bogus", "check billing-", "check serch-index", "check search"],
  ["explain", "explain", "explain --bogus", "explain billing-", "explain serch-index", "explain search"],
]

for (const [name, none, bad, ambiguous, unknown, valid] of table) {
  test(`/chief ${name}: no arg, bad arg, ambiguous prefix, unknown id, valid`, async () => {
    const { run, forms } = await boot()
    // Pick list is offered; an empty answer falls back to the usage line.
    assert.deepEqual(await run(none), [`Usage: /chief ${name} <task-id>`])
    assert.equal(forms.length, 1)
    assert.match((await run(bad))[0], /Unknown option `--bogus`[\s\S]*Nothing ran/)
    assert.match((await run(ambiguous))[0], /matches 2 tasks: `billing-fix`, `billing-refund`/)
    assert.match((await run(unknown))[0], /did you mean `search-index`\?[\s\S]*Usage: \/chief/)
    assert.match((await run(valid))[0], /search-index/)
  })
}

test("/chief check and explain offer the open task pick list and use the answer", async () => {
  const { run, forms } = await boot({ task: "search-index" })
  assert.match((await run("check"))[0], /^search-index:/)
  assert.equal(forms.length, 1)
  assert.deepEqual(forms[0].fields[0].options.map((item) => item.value).sort(), ["billing-fix", "billing-refund", "search-index"])
})

test("/chief check and explain give the usage line when the form is not available", async () => {
  const { run } = await boot({}, { interactive: false })
  assert.deepEqual(await run("explain"), ["Usage: /chief explain <task-id>"])
  assert.deepEqual(await run("check"), ["Usage: /chief check <task-id>"])
})

test("/chief doctor: bad arg is refused, valid runs", async () => {
  const { run } = await boot()
  assert.match((await run("doctor now"))[0], /^Usage: \/chief doctor\nUnexpected argument `now`/)
  assert.match((await run("doctor --fix"))[0], /Unknown option/)
  assert.match((await run("doctor"))[0], /recovery action|consistent|healthy/i)
})

test("/chief recover: enum and task validation", async () => {
  const { run } = await boot()
  const usage = "Usage: /chief recover [checklist|closure|worktree|orphan|dependency] [task-id]"
  const none = (await run("recover"))[0]
  assert.doesNotMatch(none, /^Usage/)
  const bad = (await run("recover bogus"))[0]
  assert.match(bad, new RegExp(`^${usage.replace(/[[\]|]/g, "\\$&")}`))
  assert.match(bad, /`bogus` is not a valid action[\s\S]*Valid actions: checklist, closure, worktree, orphan, dependency/)
  assert.match((await run("recover closure billing-"))[0], /matches 2 tasks/)
  assert.match((await run("recover closure serch-index"))[0], /did you mean `search-index`\?/)
  assert.doesNotMatch((await run("recover closure search"))[0], /^Usage|No task/)
  assert.doesNotMatch((await run("recover rebuild-checklist"))[0], /^Usage/)
})

test("/chief close: no arg asks, bad arg, ambiguous prefix, unknown id, valid with quoted outcome", async () => {
  const { run, forms, home } = await boot({ task: [] })
  await run("close")
  assert.equal(forms.length, 1)
  assert.match((await run("close --bogus"))[0], /Unknown option `--bogus`/)
  assert.match((await run("close billing-"))[0], /matches 2 tasks/)
  assert.match((await run("close serch-index"))[0], /did you mean `search-index`\?[\s\S]*Nothing ran/)
  const texts = await run('close billing-f "Merged the PR, all green"')
  assert.match(texts.at(-1), /Closed billing-fix/)
  const [record] = await listTaskHistory(openStore(home), "billing-fix")
  assert.equal(record.outcome, "Merged the PR, all green")
})

test("/chief close-session: no arg asks, bad arg, ambiguous prefix, unknown slug, valid", async () => {
  const { run, forms, home } = await boot({ doc: "" })
  await run("close-session")
  assert.equal(forms.length, 1)
  assert.deepEqual(forms[0].fields[0].options.map((item) => item.value).filter((value) => value.startsWith("ses_")).sort(), ["ses_one", "ses_three", "ses_two"])
  assert.match((await run("close-session --bogus"))[0], /Unknown option `--bogus`/)
  assert.match((await run("close-session ope-sprint"))[0], /matches 2 sessions: `ope-sprint-14`, `ope-sprint-15`/)
  assert.match((await run("close-session ope-sprnt-14"))[0], /did you mean `ope-sprint-14`, `ope-sprint-15`\?/)
  const texts = await run("close-session other")
  assert.match(texts.at(-1), /ses_three|other-work/)
  assert.equal(dbGetSession(openStore(home).openDb(), "ses_three").status, "closed")
})

test("/chief init takes no arguments and unknown subcommands list every usage line", async () => {
  const { run } = await boot()
  assert.match((await run("init extra"))[0], /^Usage: \/chief init\nUnexpected argument `extra`/)
  const reply = (await run("bogus"))[0]
  assert.match(reply, /^Unknown \/chief subcommand `bogus`/)
  for (const line of ["/chief init", "/chief close <task-id> [outcome…] [force]", "/chief close-session <session> [force]", "/chief check <task-id>", "/chief explain <task-id>", "/chief doctor", "/chief recover [checklist|closure|worktree|orphan|dependency] [task-id]"])
    assert.ok(reply.includes(`\`${line}\`: `), line)
})

test("the /chief description is generated from the specs", async () => {
  const { commands } = await boot()
  const text = commands.chief.description
  assert.match(text, /`\/chief check <task-id>` Close readiness/)
  assert.match(text, /`\/chief explain <task-id>` Blockers, review rules and routing/)
  assert.match(text, /`\/chief doctor` Read-only recovery report/)
})
