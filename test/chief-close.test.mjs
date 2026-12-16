// Regression: /chief-close and /chief-close-session must always reply (delivery forwarded),
// accept prompt args that skip the pick list, and /chief <sub> must dispatch.
import assert from "node:assert/strict"
import { access, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import {
  CLOSE_NO_OPEN_TASKS_MESSAGE,
  CLOSE_NO_TASK_MESSAGE,
  closeOf,
  parseCloseArgs,
} from "../src/tools/close.ts"
import {
  CLOSE_SESSION_NO_OPEN_MESSAGE,
  parseCloseSessionArgs,
} from "../src/store/sessions.ts"
import { dirSnapshot } from "./harness.mjs"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

async function boot(options = {}, formState = { status: "answered", answer: {} }) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-close-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const tools = {}
  const synthetics = []
  const forms = []
  let pendingGets = 0
  await plugin.setup({
    location: { directory: home },
    options: { close: { retro: false }, ...options },
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) =>
        edit({
          update: (_id, change) => {
            change({ id: _id, mode: "all", permissions: [{ action: "*", resource: "*", effect: "allow" }] })
          },
          default: () => {},
        }),
    },
    tool: {
      transform: async (edit) => edit({ add: (tool) => (tools[tool.name] = tool) }),
      hook: async () => {},
    },
    command: {
      transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }),
    },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      update: async () => {},
      synthetic: async (input) => {
        synthetics.push(input)
      },
      form: {
        create: async (input) => {
          const id = `frm_${forms.length + 1}`
          forms.push({ id, ...input })
          return { id }
        },
        get: async () => {
          pendingGets += 1
          if (typeof formState === "function") return formState({ pendingGets, forms })
          return { state: formState }
        },
      },
    },
  })
  return { home, commands, tools, synthetics, forms, pendingGets: () => pendingGets }
}

test("/chief check matches close refusals and leaves active and archived files intact", async () => {
  const { home, commands, tools, synthetics } = await boot()
  const task = "billing-fix"
  async function snapshot() {
    return dirSnapshot(home)
  }
  async function check() {
    const before = await snapshot()
    await commands.chief.execute({ sessionID: "chief", prompt: { text: `check ${task}` } })
    assert.deepEqual(await snapshot(), before)
    return synthetics.at(-1).text
  }
  for (const status of ["queued", "done"]) {
    await seedTask(home, task, { status, title: "Billing\nac: @criteria: A: saves" })
    const text = await check()
    assert.match(text, /Pending criteria: A/)
    await assert.rejects(tools.task_close.execute({ task }), error => text.includes(`Blocked. Next: ${error.message}`))
  }
  await seedTask(home, task, { status: "done", title: "Billing\nac: saves" })
  assert.match(await check(), /Ready \(completed\).*chief-close billing-fix/)
  await tools.task_close.execute({ task })
  assert.match(await check(), /archived \(completed\).*Criteria: saves.*verify pass.*Review: finished.*Findings: none.*no close needed/s)
})

test("chief-close and task_close agree on refusal and forced abandonment", async () => {
  const command = await boot()
  const tool = await boot()
  const task = "billing-fix"
  for (const { home } of [command, tool]) await seedTask(home, task)
  for (const force of [false, true]) {
    if (force) for (const { home } of [command, tool]) await seedTask(home, task, { status: "done" })
    await command.commands["chief-close"].execute({ sessionID: "chief", prompt: { text: force ? `${task} force` : task } })
    const reply = command.synthetics.at(-1).text
    if (force) {
      assert.match(reply, /^Closed billing-fix/)
      assert.equal((await tool.tools.task_close.execute({ task, force })).content, reply)
    } else {
      assert.match(reply, /Finish the work/)
      await assert.rejects(tool.tools.task_close.execute({ task, force }), { message: reply })
    }
  }
})

async function seedTask(home, id, { title = `Task ${id}`, status = "queued" } = {}) {
  const dir = path.join(home, ".chief", "sessions", "_unbound", "tasks")
  await mkdir(dir, { recursive: true })
  await mkdir(path.join(home, ".chief", "index"), { recursive: true })
  await writeFile(path.join(home, ".chief", "index", id), "sessions/_unbound\n")
  await writeFile(
    path.join(dir, `${id}.md`),
    `---\ntask: ${id}\ntitle: ${title}\nstatus: ${status}\n${status === "done" ? "review: finished\nfindings: none\nverify: pass\n" : ""}updated: 2026-01-01T00:00:00.000Z\n---\n\n# ${title}\n`,
  )
}

async function seedReport(home, id, outcome) {
  const dir = path.join(home, ".chief", "sessions", "_unbound", "reports")
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, `${id}.md`), `${outcome}\n`)
}

async function seedDoc(home, key, { title = key, slug, status = "open", openTasks = [] } = {}) {
  const dir = path.join(home, ".chief", "sessions", key)
  await mkdir(dir, { recursive: true })
  const tasks = openTasks
    .map((id) => `- [ ] \`${id}\` — ${id}`)
    .concat([])
    .join("\n")
  await writeFile(
    path.join(dir, "spec.md"),
    [
      "---",
      `session: ${key}`,
      ...(slug ? [`slug: ${slug}`] : []),
      `sessions: ${key}`,
      `title: ${title}`,
      `status: ${status}`,
      "updated: 2026-01-01T00:00:00.000Z",
      "---",
      "",
      `# ${title}`,
      "## Problem",
      "",
      "## Solution",
      "",
      "",
      "## Tasks",
      tasks,
      "",
    ].join("\n"),
  )
}

test("parseCloseArgs reads task, outcome and force from prompt text", () => {
  assert.equal(parseCloseArgs(""), undefined)
  assert.equal(parseCloseArgs("force"), undefined)
  assert.deepEqual(parseCloseArgs("T-1"), { task: "T-1", outcome: undefined, force: false })
  assert.deepEqual(parseCloseArgs("billing-fix Merged the PR force"), {
    task: "billing-fix",
    outcome: "Merged the PR",
    force: true,
  })
  assert.deepEqual(parseCloseArgs("T-2 --force"), { task: "T-2", outcome: undefined, force: true })
})

test("closeOf reads a multiselect answer as a list of task ids", () => {
  assert.deepEqual(closeOf({ task: ["billing-fix", "invoice-fix", "billing-fix", ""], outcome: "  shipped  ", force: "yes" }), {
    tasks: ["billing-fix", "invoice-fix"],
    outcome: "shipped",
    force: true,
  })
  assert.deepEqual(closeOf({ task: "billing-fix", outcome: "", force: "no" }), {
    tasks: ["billing-fix"],
    outcome: undefined,
    force: false,
  })
  assert.deepEqual(closeOf({ task: [], outcome: "", force: "no" }).tasks, [])
})

test("parseCloseSessionArgs reads slug/session and force", () => {
  assert.equal(parseCloseSessionArgs(""), undefined)
  assert.equal(parseCloseSessionArgs("force"), undefined)
  assert.deepEqual(parseCloseSessionArgs("ope-sprint-14"), { doc: "ope-sprint-14", force: false })
  assert.deepEqual(parseCloseSessionArgs("ses_x --force"), { doc: "ses_x", force: true })
})

test("chief-close and chief-init register alongside the chief dispatcher", async () => {
  const { commands } = await boot()
  assert.deepEqual(Object.keys(commands).sort(), [
    "chief",
    "chief-close",
    "chief-init",
    "profile",
  ])
})

test("chief-close with no open tasks says so (delivery forwarded)", async () => {
  const { commands, synthetics, forms } = await boot()
  await commands["chief-close"].execute({
    sessionID: "ses_close",
    prompt: { text: "" },
    delivery: "steer",
  })
  assert.equal(forms.length, 0)
  assert.equal(synthetics[0].resume, false)
  assert.match(synthetics[0].text, /Checking for tasks to close/)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).text, CLOSE_NO_OPEN_TASKS_MESSAGE)
})

test("chief-close pick list shows open tasks then reports selection", async () => {
  const { home, commands, synthetics, forms } = await boot(
    {},
    { status: "answered", answer: { task: "billing-fix", outcome: "", force: "no" } },
  )
  await seedTask(home, "billing-fix", { title: "Fix invoice", status: "done" })
  await seedTask(home, "other-task", { title: "Other", status: "queued" })
  await commands["chief-close"].execute({
    sessionID: "ses_pick",
    prompt: { text: "" },
    delivery: "queue",
  })
  assert.equal(forms.length, 1)
  const taskField = forms[0].fields.find((field) => field.key === "task")
  assert.equal(taskField?.type, "multiselect")
  assert.ok(taskField?.options)
  assert.deepEqual(
    taskField.options.map((option) => option.value).sort(),
    ["billing-fix", "other-task"],
  )
  assert.match(taskField.options.find((option) => option.value === "billing-fix").label, /Fix invoice/)
  assert.match(
    taskField.options.find((option) => option.value === "billing-fix").description,
    /status: done/,
  )
  assert.equal(synthetics[0].delivery, "queue")
  assert.match(synthetics[0].text, /Checking for tasks to close/)
  assert.match(synthetics[1].text, /Asking which task to close/)
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.match(synthetics.at(-1).text, /No task record for billing-fix|Closed billing-fix|is done|nothing to close/i)
})

test("chief-close with prompt task id skips the form and reports why close failed", async () => {
  const { commands, synthetics, forms } = await boot()
  await commands["chief-close"].execute({
    sessionID: "ses_t",
    prompt: { text: "T-missing" },
    delivery: "queue",
  })
  assert.equal(forms.length, 0)
  assert.match(synthetics[0].text, /Closing T-missing/)
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.match(synthetics.at(-1).text, /No task record for T-missing|nothing to close/i)
  assert.doesNotMatch(synthetics.map((item) => item.text).join("\n"), /Asking which task/)
})

test("chief-close form timeout reports clearly with delivery", async () => {
  const { home, commands, synthetics, forms } = await boot(
    { formTimeoutMs: 50 },
    { status: "pending" },
  )
  await seedTask(home, "timeout-task", { title: "Timeout", status: "queued" })
  await commands["chief-close"].execute({
    sessionID: "ses_to",
    prompt: { text: "" },
    delivery: "steer",
  })
  assert.equal(forms.length, 1)
  assert.match(synthetics.map((item) => item.text).join("\n"), /Asking which task to close/)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.match(synthetics.at(-1).text, /timed out after 0s|timed out after 1s|Could not ask which task/i)
})

test("chief-close empty form answer reports missing task id", async () => {
  const { home, commands, synthetics } = await boot(
    {},
    { status: "answered", answer: { task: [], outcome: "", force: "no" } },
  )
  await seedTask(home, "keep-open", { title: "Keep", status: "queued" })
  await commands["chief-close"].execute({
    sessionID: "ses_empty",
    prompt: { text: "" },
    delivery: "steer",
  })
  assert.equal(synthetics.at(-1).text, CLOSE_NO_TASK_MESSAGE)
})

test("chief-close multi-select closes each ticked task and reports a refusal", async () => {
  const { home, commands, synthetics } = await boot(
    {},
    {
      status: "answered",
      answer: { task: ["ready-a", "still-open", "ready-b"], outcome: "shared outcome", force: "no" },
    },
  )
  await seedTask(home, "ready-a", { title: "Ready A", status: "done" })
  await seedTask(home, "still-open", { title: "Still open", status: "queued" })
  await seedTask(home, "ready-b", { title: "Ready B", status: "done" })
  await seedReport(home, "ready-a", "Shipped A")
  await seedReport(home, "ready-b", "Shipped B")
  await commands["chief-close"].execute({
    sessionID: "ses_multi",
    prompt: { text: "" },
    delivery: "steer",
  })
  const summary = synthetics.at(-1).text
  assert.match(summary, /Closed 2 of 3/)
  assert.match(summary, /ready-a: closed/)
  assert.match(summary, /still-open: refused/)
  assert.match(summary, /still-open is queued, not done/)
  assert.match(summary, /ready-b: closed/)
  await access(path.join(home, ".chief", "sessions", "_unbound", "tasks", "still-open.md"))
  await assert.rejects(() => access(path.join(home, ".chief", "tasks", "ready-a.md")))
  await assert.rejects(() => access(path.join(home, ".chief", "tasks", "ready-b.md")))
  const wiki = await readFile(path.join(home, "wiki", "closed-tasks.md"), "utf8")
  assert.match(wiki, /ready-a Ready A — Shipped A/)
  assert.match(wiki, /ready-b Ready B — Shipped B/)
  assert.doesNotMatch(wiki, /shared outcome/)
})

test("chief-close one ticked task still uses the form outcome", async () => {
  const { home, commands, synthetics } = await boot(
    {},
    { status: "answered", answer: { task: ["ready-one"], outcome: "Form outcome", force: "no" } },
  )
  await seedTask(home, "ready-one", { title: "Ready one", status: "done" })
  await seedReport(home, "ready-one", "Report outcome")
  await commands["chief-close"].execute({
    sessionID: "ses_one",
    prompt: { text: "" },
    delivery: "steer",
  })
  assert.match(synthetics.at(-1).text, /Closed ready-one/)
  const wiki = await readFile(path.join(home, "wiki", "closed-tasks.md"), "utf8")
  assert.match(wiki, /ready-one Ready one — Form outcome/)
  assert.doesNotMatch(wiki, /Report outcome/)
})

test("/chief close forwards to chief-close with delivery", async () => {
  const { commands, synthetics } = await boot()
  assert.ok(commands.chief)
  await commands.chief.execute({
    sessionID: "ses_space",
    prompt: { text: "close T-gone" },
    delivery: "steer",
  })
  assert.match(synthetics[0].text, /Closing T-gone/)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.match(synthetics.at(-1).text, /No task record for T-gone|nothing to close/i)
})

test("chief-close-session with no open docs says so", async () => {
  const { commands, synthetics, forms } = await boot()
  await commands.chief.execute({
    sessionID: "ses_none",
    prompt: { text: "close-session" },
    delivery: "steer",
  })
  assert.equal(forms.length, 0)
  assert.match(synthetics[0].text, /Checking for sessions to archive/)
  assert.equal(synthetics.at(-1).text, CLOSE_SESSION_NO_OPEN_MESSAGE)
  assert.equal(synthetics.at(-1).delivery, "steer")
})

test("chief-close-session pick list shows open docs then archives selection", async () => {
  const { home, commands, synthetics, forms } = await boot(
    {},
    { status: "answered", answer: { doc: "sprint-a", force: "no" } },
  )
  await seedDoc(home, "sprint-a", {
    title: "Sprint A",
    slug: "sprint-a",
    openTasks: [],
  })
  await seedDoc(home, "sprint-b", {
    title: "Sprint B",
    slug: "sprint-b",
    openTasks: ["t-1", "t-2"],
  })
  await seedDoc(home, "old-closed", { title: "Old", status: "closed" })
  await commands.chief.execute({
    sessionID: "ses_doc_pick",
    prompt: { text: "close-session" },
    delivery: "queue",
  })
  assert.equal(forms.length, 1)
  const docField = forms[0].fields.find((field) => field.key === "doc")
  assert.deepEqual(
    docField.options.map((option) => option.value).sort(),
    ["sprint-a", "sprint-b"],
  )
  assert.match(docField.options.find((option) => option.value === "sprint-b").description, /2 open tasks/)
  assert.match(synthetics.map((item) => item.text).join("\n"), /Asking which session to archive/)
  assert.match(synthetics.at(-1).text, /Archived session sprint-a|kept on disk/i)
})

test("chief-close-session prompt args skip the list", async () => {
  const { home, commands, synthetics, forms } = await boot()
  await seedDoc(home, "direct-slug", { title: "Direct", slug: "direct-slug" })
  await commands.chief.execute({
    sessionID: "ses_direct",
    prompt: { text: "close-session direct-slug" },
    delivery: "steer",
  })
  assert.equal(forms.length, 0)
  assert.doesNotMatch(synthetics.map((item) => item.text).join("\n"), /Asking which session/)
  assert.match(synthetics[0].text, /Archiving session direct-slug/)
  assert.match(synthetics.at(-1).text, /Archived session direct-slug/)
})

test("chief-close-session refuses open checklist unless force", async () => {
  const { home, commands, synthetics } = await boot()
  await seedDoc(home, "busy", { title: "Busy", openTasks: ["still-1"] })
  await commands.chief.execute({
    sessionID: "ses_busy",
    prompt: { text: "close-session busy" },
    delivery: "steer",
  })
  assert.match(synthetics.at(-1).text, /still has open checklist tasks \(still-1\)/)
  synthetics.length = 0
  await commands.chief.execute({
    sessionID: "ses_busy",
    prompt: { text: "close-session busy force" },
    delivery: "steer",
  })
  assert.match(synthetics.at(-1).text, /Forced with open tasks still listed: still-1/)
})

test("chief-close-session form timeout reports clearly", async () => {
  const { home, commands, synthetics } = await boot(
    { formTimeoutMs: 50 },
    { status: "pending" },
  )
  await seedDoc(home, "to-doc", { title: "Timeout doc" })
  await commands.chief.execute({
    sessionID: "ses_doc_to",
    prompt: { text: "close-session" },
    delivery: "queue",
  })
  assert.match(synthetics.map((item) => item.text).join("\n"), /Asking which session to archive/)
  assert.match(synthetics.at(-1).text, /timed out|Could not ask which session/i)
  assert.equal(synthetics.at(-1).delivery, "queue")
})

test("/chief close-session forwards to chief-close-session with delivery", async () => {
  const { home, commands, synthetics } = await boot()
  await seedDoc(home, "via-space", { title: "Via space" })
  await commands.chief.execute({
    sessionID: "ses_space_doc",
    prompt: { text: "close-session via-space" },
    delivery: "steer",
  })
  assert.match(synthetics[0].text, /Archiving session via-space/)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.match(synthetics.at(-1).text, /Archived session via-space/)
})

test("/chief without a subcommand reports usage with delivery", async () => {
  const { commands, synthetics } = await boot()
  await commands.chief.execute({
    sessionID: "ses_help",
    prompt: { text: "" },
    delivery: "queue",
  })
  assert.equal(synthetics.length, 1)
  assert.equal(synthetics[0].delivery, "queue")
  assert.match(synthetics[0].text, /Unknown \/chief subcommand/)
  assert.match(synthetics[0].text, /chief close-session/)
})

async function seedOrphan(home, id) {
  const dir = path.join(home, ".chief", "sessions", "_unbound", "tasks")
  await mkdir(dir, { recursive: true })
  await mkdir(path.join(home, ".chief", "index"), { recursive: true })
  await writeFile(path.join(home, ".chief", "index", id), "sessions/_unbound\n")
  await writeFile(path.join(dir, `${id}.md`), `---\ntask: ${id}\nstatus: queued\nupdated: 2026-01-01T00:00:00.000Z\n---\n`)
}

test("chief-close leaves orphaned records out and clears one without a wiki line", async () => {
  const { home, commands, synthetics, forms, tools } = await boot()
  await seedOrphan(home, "alerts")
  await commands["chief-close"].execute({ sessionID: "ses_o", prompt: { text: "" } })
  assert.equal(forms.length, 0)
  assert.equal(synthetics.at(-1).text, CLOSE_NO_OPEN_TASKS_MESSAGE)
  const status = (await tools.task_status.execute({})).content
  assert.match(status, /orphaned: .*\/chief-close alerts/)
  await commands["chief-close"].execute({ sessionID: "ses_o", prompt: { text: "alerts" } })
  assert.match(synthetics.at(-1).text, /^Closed alerts/)
  assert.match(synthetics.at(-1).text, /skipped the wiki line/)
  await assert.rejects(readFile(path.join(home, "wiki", "closed-tasks.md"), "utf8"), { code: "ENOENT" })
})
