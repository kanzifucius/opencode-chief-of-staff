import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { independentStores, interruptAt } from "./harness.mjs"
import plugin from "../src/index.ts"
import { taskGeneration } from "../src/store/history.ts"
import { openStore } from "../src/store/paths.ts"
import { reconcileProject } from "../src/store/reconcile.ts"
import { entryFromTask, renderSessionBrief } from "../src/store/session-codec.ts"
import { renderTask, taskSnapshot } from "../src/store/task-codec.ts"
import { DOCTOR_USAGE, projectDoctor, renderDoctor } from "../src/tools/doctor.ts"
import { plantBriefFile, plantTaskFile, plantWorktreeFile, reportPath, unboundReport } from "./folder-fixture.mjs"

const when = "`npm test`"
const ac = "The task ships."
const HEALTHY = "Project is consistent. No recovery actions."
const REFUSED = `${DOCTOR_USAGE}\nThe command takes no arguments and does not change files.`

test("a consistent project is one line, including live work", async () => {
  const { left: store } = await independentStores()
  assert.equal(await projectDoctor(store), HEALTHY)

  const brief = "ses_ok"
  const tree = path.join(store.home, "trees", "ok-run")
  await mkdir(tree, { recursive: true })
  const fields = { briefSession: brief, doneWhen: when, ac }
  const wait = await putTask(store, { ...fields, task: "ok-wait", title: "Wait", status: "queued" })
  const tasks = [
    wait,
    await putTask(store, { ...fields, task: "ok-next", title: "Next", status: "queued", blockedBy: ["ok-wait"] }),
    await putTask(store, {
      ...fields, task: "ok-run", title: "Run", status: "running", worktree: tree, branch: "cos/ok-run", repo: "demo",
    }),
    await putTask(store, { ...fields, task: "ok-done", title: "Done", status: "done" }),
  ]
  await putBrief(store, brief, tasks)
  await treeFor(store, tasks.find((task) => task.task === "ok-run"))
  await store.save("runs", "cos-running", {
    runId: "cos-running", task: "ok-run", label: "impl", agent: "worker", parent: "chief",
    routedAt: "2026-01-01T00:00:00.000Z", startedAt: "2026-01-01T00:01:00.000Z",
    report: await reportPath(store, "ok-run"), reportWritten: true,
  })
  const before = await snapshot(store.home)
  assert.equal(await projectDoctor(store, "  \n"), HEALTHY)
  assert.deepEqual((await reconcileProject(store)).findings, [])
  assert.deepEqual(await snapshot(store.home), before)
})

test("findings stay in reconcile order inside Now, Soon, and Later", async () => {
  const { left: store } = await independentStores()
  await plantMixed(store)
  const before = await snapshot(store.home)
  const result = await reconcileProject(store)
  const text = await projectDoctor(store)
  assert.deepEqual(await snapshot(store.home), before)
  assert.deepEqual(countBy(result.findings, "remedy"), {
    "resume-closure": 1,
    "reassociate-worktree": 1,
    "reconcile-dependency": 2,
    "rebuild-checklist": 1,
    "resolve-orphan": 2,
  })
  assert.match(text, /^7 recovery actions\. Nothing was changed\./)
  assert.ok(text.indexOf("\nNow\n") < text.indexOf("\nSoon\n") && text.indexOf("\nSoon\n") < text.indexOf("\nLater\n"))
  assert.deepEqual(bullets(section(text, "Now")), summaries(result, ["resume-closure"]))
  assert.deepEqual(bullets(section(text, "Soon")), summaries(result, [
    "reassociate-worktree",
    "reconcile-dependency",
    "rebuild-checklist",
  ]))
  assert.deepEqual(bullets(section(text, "Later")), summaries(result, ["resolve-orphan"]))
  assert.match(section(text, "Now"), /Closure for halted stopped at archive/)
  assert.match(section(text, "Soon"), /Reassociate the worktree/)
  assert.match(section(text, "Soon"), /blockedBy for left cycles/)
  assert.match(section(text, "Soon"), /blockedBy for right cycles/)
  assert.match(section(text, "Soon"), /does not match drift/)
  assert.match(section(text, "Later"), /reports\/stray\.md/)
  assert.match(section(text, "Later"), /Run cos-orphan has no task id/)
  const soon = section(text, "Soon")
  assert.ok(soon.indexOf("Reassociate the worktree") < soon.indexOf("blockedBy for left"))
  assert.ok(soon.indexOf("blockedBy for left") < soon.indexOf("blockedBy for right"))
  assert.ok(soon.indexOf("blockedBy for right") < soon.indexOf("does not match drift"))
  const later = section(text, "Later")
  assert.ok(later.indexOf("reports/stray.md") < later.indexOf("Run cos-orphan"))
})

test("a single orphan omits empty urgency groups", () => {
  const text = renderDoctor({
    consistent: false,
    findings: [{
      category: "report",
      remedy: "resolve-orphan",
      summary: "Remove the leftover report.",
    }],
  })
  assert.equal(text, "1 recovery action. Nothing was changed.\n\nLater\n- Remove the leftover report.")
  assert.equal(renderDoctor({ consistent: true, findings: [] }), HEALTHY)
})

test("repair arguments are refused before the comparison", async () => {
  const { left: store } = await independentStores()
  const blocked = interruptAt(store, "tasks")
  assert.equal(await projectDoctor(blocked, "--fix"), REFUSED)
  assert.equal(await projectDoctor(blocked, "billing-fix"), REFUSED)
  await assert.rejects(() => projectDoctor(blocked, "   "), /Interrupted at tasks/)
})

test("a held task lock stays out of the report", async () => {
  const { left: store } = await independentStores()
  const task = await putTask(store, { task: "halted", title: "Halted", status: "running", briefSession: "ses_hold" })
  await putBrief(store, "ses_hold", [task])
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", { key, stage: "wiki", terminal: "completed", force: false })
  assert.match(await projectDoctor(store), /Now\n- Closure for halted stopped at wiki/)
  await mkdir(store.file("locks"), { recursive: true })
  await mkdir(store.file("locks", "halted"))
  const before = await snapshot(store.home)
  assert.equal(await projectDoctor(store), HEALTHY)
  assert.deepEqual(await snapshot(store.home), before)
})

test("/chief-doctor replies, refuses repair arguments, and does not write", async () => {
  const { home, commands, synthetics } = await boot()
  const store = openStore(home)
  await plantMixed(store)
  const before = await snapshot(home)
  await commands["chief-doctor"].execute({ sessionID: "chief", prompt: { text: "   " }, delivery: "steer" })
  assert.deepEqual(await snapshot(home), before)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).description, synthetics.at(-1).text)
  assert.equal(synthetics.at(-1).text, await projectDoctor(store))
  assert.match(synthetics.at(-1).text, /Now[\s\S]*Soon[\s\S]*Later/)

  await commands["chief-doctor"].execute({ sessionID: "chief", prompt: { text: "--fix" }, delivery: "queue" })
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.equal(synthetics.at(-1).text, REFUSED)
  assert.deepEqual(await snapshot(home), before)

  await commands["chief"].execute({ sessionID: "chief", prompt: { text: "doctor" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /Unknown \/chief subcommand/)
  assert.doesNotMatch(synthetics.at(-1).text, /recovery action/)
  assert.deepEqual(await snapshot(home), before)
})

function summaries(result, remedies) {
  const rank = new Map(remedies.map((remedy, index) => [remedy, index]))
  return result.findings
    .map((finding, index) => ({ finding, index }))
    .filter((item) => rank.has(item.finding.remedy))
    .sort((a, b) => rank.get(a.finding.remedy) - rank.get(b.finding.remedy) || a.index - b.index)
    .map((item) => item.finding.summary)
}

function countBy(findings, key) {
  const counts = {}
  for (const finding of findings) counts[finding[key]] = (counts[finding[key]] ?? 0) + 1
  return counts
}

function section(text, name) {
  const marker = `\n${name}\n`
  const start = text.indexOf(marker)
  assert.ok(start >= 0, name)
  const body = text.slice(start + marker.length)
  const next = body.search(/\n(?:Now|Soon|Later)\n/)
  return next < 0 ? body : body.slice(0, next)
}

function bullets(text) {
  return text.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2))
}

async function plantMixed(store) {
  const brief = "ses_mix"
  const fields = { briefSession: brief, doneWhen: when, ac }
  const named = path.join(store.home, "trees", "split-task")
  const recorded = path.join(store.home, "trees", "split-record")
  await mkdir(named, { recursive: true })
  await mkdir(recorded, { recursive: true })
  const halted = await putTask(store, { ...fields, task: "halted", title: "Halted", status: "running" })
  const drift = await putTask(store, { ...fields, task: "drift", title: "Drift", status: "queued" })
  const split = await putTask(store, {
    ...fields, task: "split", title: "Split", status: "running", worktree: named, branch: "cos/split", repo: "demo",
  })
  const left = await putTask(store, { ...fields, task: "left", title: "Left", status: "queued", blockedBy: ["right"] })
  const right = await putTask(store, { ...fields, task: "right", title: "Right", status: "queued", blockedBy: ["left"] })
  const entries = [halted, drift, split, left, right].map((task) => entryFromTask(task, true))
  entries.find((entry) => entry.id === "drift").title = "Drifted title"
  await putBrief(store, brief, [], entries)
  await treeFor(store, split, { path: recorded })
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", { key, stage: "archive", terminal: "completed", force: false })
  await mkdir(path.dirname(unboundReport(store, "stray.md")), { recursive: true })
  await writeFile(unboundReport(store, "stray.md"), "orphan\n")
  await store.save("runs", "cos-orphan", { runId: "cos-orphan", label: "impl", agent: "worker" })
}

async function putTask(store, fields) {
  const file = taskSnapshot({
    status: "queued",
    updated: "2026-01-01T00:00:00.000Z",
    body: `# ${fields.task}\n`,
    doneWhen: when,
    ac,
    ...fields,
  })
  await plantTaskFile(store, file, renderTask(file))
  return taskSnapshot(file)
}

async function putBrief(store, session, tasks, extra = []) {
  const entries = [...tasks.map((task) => entryFromTask(task, true)), ...extra]
  await plantBriefFile(store, session, renderSessionBrief({
    session,
    sessions: [session],
    title: session,
    status: "open",
    updated: "2026-01-01T00:00:00.000Z",
    decisions: [],
    tasks: entries,
    body: "",
  }), [...tasks.map((task) => task.task), ...extra.map((entry) => entry.id).filter(Boolean)])
}

async function treeFor(store, task, extra = {}) {
  const tree = path.join(store.home, "trees", task.task)
  const record = {
    task: task.task,
    repo: task.repo ?? "demo",
    path: extra.path ?? tree,
    branch: task.branch ?? `cos/${task.task}`,
    created: true,
    at: "2026-01-01T00:00:00.000Z",
    ...extra,
    task: extra.task ?? task.task,
  }
  if (extra.exists !== false) await mkdir(record.path, { recursive: true })
  await plantWorktreeFile(store, task.task, record)
  return record
}

async function snapshot(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const rows = await Promise.all(entries.map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name)
    return [file, entry.isFile() && await readFile(file)]
  }))
  rows.sort((a, b) => a[0].localeCompare(b[0]))
  return rows
}

async function boot() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-doctor-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  await plugin.setup({
    location: { directory: home },
    options: {},
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) => edit({ update: () => {}, default: () => {} }),
    },
    tool: { transform: async () => {}, hook: async () => {} },
    command: { transform: async (edit) => edit({ add: (command) => { commands[command.name] = command } }) },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      update: async () => {},
      synthetic: async (input) => { synthetics.push(input) },
      form: { create: async () => ({ id: "frm" }), get: async () => ({ state: { status: "answered", answer: {} } }) },
    },
  })
  return { home, commands, synthetics }
}
