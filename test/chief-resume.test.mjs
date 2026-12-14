import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { independentStores, interruptAt } from "./harness.mjs"
import plugin from "../src/index.ts"
import { taskGeneration } from "../src/store/history.ts"
import { openStore } from "../src/store/paths.ts"
import { entryFromTask, renderSessionBrief } from "../src/store/session-codec.ts"
import { recommendContinuation } from "../src/store/resume.ts"
import { renderTask, taskSnapshot } from "../src/store/task-codec.ts"
import { chiefResume, RESUME_USAGE, renderContinuation } from "../src/tools/resume.ts"

const when = "`npm test`"
const ac = "The task ships."
const REFUSED = `${RESUME_USAGE}\nThe command takes an optional session and does not change files.`
const LEAD = "Continue pay-run, then start bill-open, pay-next, and loose-task, and resolve the decision on bill-ask. Do not repeat pay-done, stray-done, or the cancelled attempt of old-try. Nothing was changed."

test("an empty project has nothing to continue and does not write", async () => {
  const { left: store } = await independentStores()
  const before = await snapshot(store.home)
  assert.equal(await chiefResume(store, "  \n"), "Nothing to continue. No open session brief. Nothing was changed.")
  assert.equal((await recommendContinuation(store)).recovery, 0)
  assert.deepEqual(await snapshot(store.home), before)
})

test("resume reconstructs work across sessions and does not repeat completed attempts", async () => {
  const { left: store } = await independentStores()
  await plantProject(store)
  const before = await snapshot(store.home)
  const plan = await recommendContinuation(store)
  const text = await chiefResume(store)
  assert.equal(text, renderContinuation(plan))
  assert.deepEqual(await snapshot(store.home), before)
  assert.equal(plan.missing, false)
  assert.equal(plan.recovery, 0)
  assert.equal(plan.recommendation, LEAD)
  assert.deepEqual(plan.continueWith, [
    { task: "pay-run", action: "continue" },
    { task: "bill-open", action: "start" },
    { task: "pay-next", action: "start" },
    { task: "loose-task", action: "start" },
    { task: "bill-ask", action: "decide" },
  ])
  assert.deepEqual(plan.doNotRepeat, ["pay-done", "stray-done", "the cancelled attempt of old-try"])
  assert.ok(!plan.continueWith.some((step) => step.task === "pay-done" || step.task === "old-try" || step.task === "pay-wait" || step.task === "old-done"))

  const bill = section(text, "Session bill-week")
  const notes = section(text, "Session notes-only")
  const sprint = section(text, "Session ope-sprint (invoice)")
  const loose = section(text, "No session brief")
  assert.ok(text.indexOf("Session bill-week") < text.indexOf("Session notes-only"))
  assert.ok(text.indexOf("Session notes-only") < text.indexOf("Session ope-sprint (invoice)"))
  assert.ok(text.indexOf("Session ope-sprint (invoice)") < text.indexOf("\nNo session brief\n"))
  assert.match(sprint, /Chats: ses_one, ses_two/)
  assert.match(sprint, /Goal: Ship the invoice fix\./)
  assert.match(sprint, /D1 \(2026-01-01\): Keep the tax line — Yes, on the invoice\./)
  assert.match(sprint, /D2 \(2026-01-02\): Ship behind a flag — No\./)
  assert.match(sprint, /pay-done \(Invoice payment\) attempt 1 — completed at 2026-02-01T00:00:00\.000Z\. Outcome: Shipped\. Do not repeat\./)
  assert.equal(sprint.split("pay-done").length - 1, 1)
  assert.match(sprint, /pay-run \(Collect payment\) attempt 1 — started in cos-aaaaaaaa and has no submit\. Continue this attempt\. Do not start another\./)
  assert.match(sprint, /pay-next — Send the invoice \(queued\) — blockers are completed\. Start this\./)
  assert.doesNotMatch(sprint, /pay-wait/)
  assert.match(notes, /Goal: Keep the glossary\./)
  assert.match(notes, /D1 \(2026-01-03\): Term for the tax line — Call it VAT\./)
  assert.match(notes, /Completed: none\./)
  assert.match(notes, /Interrupted: none\./)
  assert.match(notes, /Ready: none\./)
  assert.match(bill, /old-try \(Old try\) attempt 1 — closed as cancelled at 2026-01-01T00:00:00\.000Z\. Do not repeat\./)
  assert.match(bill, /bill-ask — Ask finance \(needs-decision\) — resolve the decision before implementing\./)
  assert.match(bill, /bill-open — Clear one item \(queued\) — nothing blocks this\. Start this\./)
  assert.match(loose, /stray-done \(Stray\) attempt 1 — completed at 2026-01-05T00:00:00\.000Z\. Outcome: Left behind\. Do not repeat\./)
  assert.match(loose, /loose-task — Loose end \(queued\) — nothing blocks this\. Start this\./)
  assert.doesNotMatch(text, /old-sprint|old-done|Retired/)
  assert.doesNotMatch(text, /Recovery:/)

  const focused = await chiefResume(store, "invoice")
  assert.match(focused, /^Continue pay-run, then start pay-next\. Do not repeat pay-done\. Nothing was changed\./)
  assert.match(focused, /Chats: ses_one, ses_two/)
  assert.doesNotMatch(focused, /bill-open|loose-task|notes-only|old-sprint|stray-done/)
  assert.match(await chiefResume(store, "ses_two"), /Session ope-sprint \(invoice\)/)
  assert.doesNotMatch(await chiefResume(store, "ses_two"), /Session bill-week/)

  const closed = await chiefResume(store, "old-sprint")
  assert.match(closed, /^Nothing to continue\. Do not repeat old-done\. Nothing was changed\./)
  assert.match(closed, /Session old-sprint — Retired sprint \(closed\)/)
  assert.match(closed, /old-done \(Retired work\) attempt 1 — completed at 2026-01-04T00:00:00\.000Z/)
  assert.doesNotMatch(closed, /Start old-done|pay-run/)
  assert.equal(await chiefResume(store, "missing-brief"), "No session brief for missing-brief. Check the session, slug, or attached chat.")
  assert.deepEqual(await snapshot(store.home), before)
})

test("a submitted run stays ready and a superseded attempt is not started again", async () => {
  const { left: store } = await independentStores()
  await putTask(store, { task: "sub-run", title: "Submit", status: "running", briefSession: "ses_sub" })
  await putBrief(store, { session: "ses_sub", title: "Submit", goal: "Finish the run." })
  await plant(store, event(1, "sub-run", "2026-04-01T00:00:00.000Z", "started", "cos-dddddddd"))
  await plant(store, event(2, "sub-run", "2026-04-01T01:00:00.000Z", "submitted", "cos-dddddddd"))
  const submitted = await chiefResume(store)
  assert.match(submitted, /^Continue sub-run\. Nothing was changed\./)
  assert.match(submitted, /Interrupted: none\./)
  assert.match(submitted, /the latest run was submitted\. Continue this\./)
  assert.doesNotMatch(submitted, /has no submit|Do not start another/)

  const reopened = (await independentStores()).left
  await putTask(reopened, { task: "again-task", title: "Again", status: "queued", briefSession: "ses_re", body: "# again-task\n\nreopened\n" })
  await putBrief(reopened, { session: "ses_re", title: "Reopen", goal: "Try again." })
  await reopened.save("history", "old-attempt", archive("again-task", "superseded", "2026-01-01T00:00:00.000Z", "old-revision", {
    briefSession: "ses_re", title: "Again",
  }))
  const text = await chiefResume(reopened)
  assert.match(text, /^Start again-task\. Do not repeat the superseded attempt of again-task\. Nothing was changed\./)
  assert.match(text, /Closed\n- again-task \(Again\) attempt 1 — closed as superseded at 2026-01-01T00:00:00\.000Z/)
  assert.match(text, /Completed: none\./)
  assert.match(text, /again-task — Again \(queued\) — nothing blocks this\. Start this\./)
  assert.equal((await recommendContinuation(reopened)).continueWith.find((step) => step.task === "again-task")?.action, "start")
})

test("an interrupted close is recommended and not repaired", async () => {
  const { left: store } = await independentStores()
  const task = await putTask(store, { task: "halted", title: "Halted", status: "running", briefSession: "ses_halt" })
  await putBrief(store, { session: "ses_halt", title: "Halt", goal: "Finish the close.", tasks: [task] })
  const { key } = await taskGeneration(store, "halted")
  await store.save("closures", "halted", { key, stage: "archive", terminal: "completed", force: false })
  const before = await snapshot(store.home)
  const text = await chiefResume(store)
  assert.equal(text, await chiefResume(store))
  assert.match(text, /^Resume the close for halted\. Nothing was changed\./)
  assert.match(text, /Closure for halted stopped at archive\. Resume task_close for this generation\. Continue by resuming the close\. Do not repeat the work\./)
  assert.match(text, /Recovery: 1 finding stays with \/chief-doctor\. This command does not change files\./)
  assert.doesNotMatch(text, /Start halted|Do not repeat halted/)
  assert.deepEqual((await recommendContinuation(store)).continueWith, [{ task: "halted", action: "resume-close" }])
  assert.deepEqual(await snapshot(store.home), before)

  await mkdir(store.file("tasks", "halted.md.lock"))
  const held = await snapshot(store.home)
  const hidden = await chiefResume(store)
  assert.match(hidden, /^Continue halted\. Nothing was changed\./)
  assert.match(hidden, /is running and has no finished run/)
  assert.doesNotMatch(hidden, /Resume the close|Recovery:/)
  assert.deepEqual(await snapshot(store.home), held)
})

test("a dependency cycle is not ready work", async () => {
  const { left: store } = await independentStores()
  const fields = { briefSession: "ses_cycle" }
  const left = await putTask(store, { ...fields, task: "left", title: "Left", status: "queued", blockedBy: ["right"] })
  const right = await putTask(store, { ...fields, task: "right", title: "Right", status: "queued", blockedBy: ["left"] })
  await putBrief(store, { session: "ses_cycle", title: "Cycle", goal: "Unblock the pair.", tasks: [left, right] })
  const before = await snapshot(store.home)
  const text = await chiefResume(store)
  assert.match(text, /^Nothing to continue\. Nothing was changed\./)
  assert.match(text, /Ready: none\./)
  assert.match(text, /Recovery: 2 findings stay with \/chief-doctor/)
  assert.doesNotMatch(text, /Start left|Start right/)
  assert.deepEqual((await recommendContinuation(store)).continueWith, [])
  assert.deepEqual(await snapshot(store.home), before)
})

test("repair arguments are refused before the project is read", async () => {
  const { left: store } = await independentStores()
  const blocked = interruptAt(store, "sessions")
  assert.equal(await chiefResume(blocked, "--fix"), REFUSED)
  assert.equal(await chiefResume(blocked, "ope-sprint extra"), REFUSED)
  await assert.rejects(() => chiefResume(blocked, "   "), /Interrupted at sessions/)
  const tasks = interruptAt(store, "tasks")
  assert.equal(await chiefResume(tasks, "no-such-brief"), "No session brief for no-such-brief. Check the session, slug, or attached chat.")
})

test("/chief-resume replies, refuses repair arguments, and does not write", async () => {
  const { home, commands, synthetics } = await boot()
  const store = openStore(home)
  await plantProject(store)
  const before = await snapshot(home)
  await commands["chief-resume"].execute({ sessionID: "chief", prompt: { text: "   " }, delivery: "steer" })
  assert.deepEqual(await snapshot(home), before)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).description, synthetics.at(-1).text)
  assert.equal(synthetics.at(-1).text, await chiefResume(store))
  assert.match(synthetics.at(-1).text, /^Continue pay-run/)

  await commands["chief-resume"].execute({ sessionID: "chief", prompt: { text: "--fix" }, delivery: "queue" })
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.equal(synthetics.at(-1).text, REFUSED)
  assert.deepEqual(await snapshot(home), before)

  await commands["chief"].execute({ sessionID: "chief", prompt: { text: "resume" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /Unknown \/chief subcommand/)
  assert.doesNotMatch(synthetics.at(-1).text, /Nothing was changed|Continue pay-run/)
  assert.deepEqual(await snapshot(home), before)
})

function section(text, heading) {
  const start = text.indexOf(heading)
  assert.notEqual(start, -1, heading)
  const next = text.indexOf("\n\n", start)
  return text.slice(start, next === -1 ? undefined : next)
}

async function plantProject(store) {
  const sprint = "ope-sprint"
  const fields = { briefSession: sprint, doneWhen: when, ac }
  const payDone = await putTask(store, { ...fields, task: "pay-done", title: "Invoice payment", status: "done" })
  const { revision } = await taskGeneration(store, "pay-done")
  await store.save("history", "pay-done-gen", archive("pay-done", "completed", "2026-02-01T00:00:00.000Z", revision, {
    briefSession: sprint, title: "Invoice payment", outcome: "Shipped",
  }))
  const payRun = await putTask(store, { ...fields, task: "pay-run", title: "Collect payment", status: "running" })
  const payNext = await putTask(store, { ...fields, task: "pay-next", title: "Send the invoice", status: "queued", blockedBy: ["pay-done"] })
  const payWait = await putTask(store, { ...fields, task: "pay-wait", title: "Wait for the run", status: "queued", blockedBy: ["pay-run"] })
  await putBrief(store, {
    session: sprint,
    slug: "invoice",
    sessions: ["ses_one", "ses_two"],
    title: "Invoice sprint",
    goal: "Ship the invoice fix.",
    decisions: [
      { n: 1, question: "Keep the tax line", answer: "Yes, on the invoice", date: "2026-01-01" },
      { n: 2, question: "Ship behind a flag", answer: "No", date: "2026-01-02" },
    ],
    tasks: [payDone, payRun, payNext, payWait],
  })
  await plant(store, event(1, "pay-run", "2026-04-01T00:00:00.000Z", "started", "cos-aaaaaaaa"))

  const week = "bill-week"
  const billOpen = await putTask(store, { briefSession: week, task: "bill-open", title: "Clear one item", status: "queued" })
  const billAsk = await putTask(store, { briefSession: week, task: "bill-ask", title: "Ask finance", status: "needs-decision" })
  await putBrief(store, { session: week, title: "Backlog", goal: "Clear the backlog.", tasks: [billOpen, billAsk] })
  await store.save("history", "old-try-gen", archive("old-try", "cancelled", "2026-01-01T00:00:00.000Z", "c".repeat(64), {
    briefSession: week, title: "Old try",
  }))

  await putBrief(store, {
    session: "notes-only",
    title: "Glossary",
    goal: "Keep the glossary.",
    decisions: [{ n: 1, question: "Term for the tax line", answer: "Call it VAT", date: "2026-01-03" }],
  })

  const oldDone = await putTask(store, { briefSession: "old-sprint", task: "old-done", title: "Retired work", status: "done" })
  const oldRevision = (await taskGeneration(store, "old-done")).revision
  await store.save("history", "old-done-gen", archive("old-done", "completed", "2026-01-04T00:00:00.000Z", oldRevision, {
    briefSession: "old-sprint", title: "Retired work",
  }))
  await putBrief(store, {
    session: "old-sprint", title: "Retired sprint", status: "closed", goal: "Retired.", tasks: [oldDone],
  })

  await putTask(store, { task: "loose-task", title: "Loose end", status: "queued" })
  await store.save("history", "stray-done-gen", archive("stray-done", "completed", "2026-01-05T00:00:00.000Z", "e".repeat(64), {
    briefSession: "gone-brief", title: "Stray", outcome: "Left behind",
  }))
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
  await mkdir(store.file("tasks"), { recursive: true })
  await writeFile(store.file("tasks", `${file.task}.md`), renderTask(file))
  return taskSnapshot(file)
}

async function putBrief(store, brief) {
  await mkdir(store.file("sessions"), { recursive: true })
  await writeFile(store.file("sessions", `${brief.session}.md`), renderSessionBrief({
    session: brief.session,
    slug: brief.slug,
    sessions: brief.sessions ?? [brief.session],
    title: brief.title ?? brief.session,
    status: brief.status ?? "open",
    updated: "2026-01-01T00:00:00.000Z",
    goal: brief.goal,
    decisions: brief.decisions ?? [],
    tasks: (brief.tasks ?? []).map((task) => entryFromTask(task, true)),
    body: "",
  }))
}

function archive(id, terminal, closedAt, revision, extra = {}) {
  return {
    task: id,
    title: extra.title ?? id,
    terminal,
    closedAt,
    revision,
    updated: closedAt,
    briefSession: extra.briefSession,
    ...(extra.outcome ? { outcome: extra.outcome } : {}),
  }
}

function event(n, task, timestamp, action, runId) {
  return {
    eventId: n.toString(16).padStart(64, "0"),
    timestamp,
    kind: "lifecycle",
    action,
    actor: "child",
    task,
    runId,
    reasons: [`${action} ${runId}`],
  }
}

function plant(store, value) {
  return store.save("events", value.eventId, value)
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
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-resume-")))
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
