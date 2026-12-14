// Readable task ids: slugify, deriveTaskId, task_open, and titles on the board / status.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { boardLabel, taskRows } from "../src/tui/board.ts"
import { deriveTaskId, isTaskId, openStore, slugify, TASK_ID_MAX } from "../src/store/paths.ts"
import { fullHost } from "./harness.mjs"

test("slugify lowercases and hyphenates", () => {
  assert.equal(slugify("Fix Invoice Rounding!"), "fix-invoice-rounding")
  assert.equal(slugify("  café  menu  "), "cafe-menu")
  assert.equal(slugify("!!!"), "")
})

test("deriveTaskId builds work-item-slug ids, caps length, and avoids collisions", () => {
  assert.equal(deriveTaskId({ title: "Fix Invoice Rounding" }), "fix-invoice-rounding")
  assert.equal(deriveTaskId({ title: "Fix invoice", workItem: "OPE-10" }), "ope-10-fix-invoice")
  assert.equal(deriveTaskId({ title: "Fix invoice", workItem: "billing" }), "billing-fix-invoice")
  assert.ok(isTaskId(deriveTaskId({ title: "Fix invoice" })))
  assert.ok(isTaskId("T-12"))
  const long = "a".repeat(80)
  assert.ok(deriveTaskId({ title: long }).length <= TASK_ID_MAX)
  assert.equal(
    deriveTaskId({ title: "Fix invoice", taken: ["fix-invoice"] }),
    "fix-invoice-2",
  )
  assert.equal(
    deriveTaskId({ title: "Fix invoice", taken: ["fix-invoice", "fix-invoice-2"] }),
    "fix-invoice-3",
  )
})

test("task_open allocates a readable id, stores the title, and refuses collisions", async () => {
  const h = await fullHost()
  const first = await h.open({ title: "Fix invoice rounding", workItem: "billing", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  assert.match(first, /Opened billing-fix-invoice-rounding/)
  assert.match(await h.taskFile("billing-fix-invoice-rounding"), /title: Fix invoice rounding/)
  assert.match(await h.taskFile("billing-fix-invoice-rounding"), /status: queued/)
  const again = await h.open({ title: "Fix invoice rounding", workItem: "billing", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  assert.match(again, /Opened billing-fix-invoice-rounding-2/)
  await assert.rejects(h.open({ title: "x", task: "bad id", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."}), /is not a task id/)
  await assert.rejects(h.open({ title: "x", task: "billing-fix-invoice-rounding", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."}), /already exists/)
  const explicit = await h.open({ title: "Legacy style", task: "T-99", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  assert.match(explicit, /Opened T-99/)
  assert.match(await h.taskFile("T-99"), /title: Legacy style/)
})

test("task_status and the board show the title beside the id", async () => {
  const h = await fullHost()
  await h.open({ title: "Readable names", workItem: "ope-10", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  const out = await h.status({ task: "ope-10-readable-names" })
  assert.match(out, /^task\ttitle\tstatus\tagent\t/)
  assert.match(out, /ope-10-readable-names\tReadable names\tqueued\t-\t/)
  const rows = await taskRows(openStore(h.home))
  const row = rows.find((item) => item.task === "ope-10-readable-names")
  assert.equal(row.title, "Readable names")
  assert.equal(boardLabel(row), "ope-10-readable-names — Readable names  queued")
  await h.worktree({ task: "ope-10-readable-names", repo: "app" })
  const record = JSON.parse(await readFile(await h.located("worktrees/ope-10-readable-names.json"), "utf8"))
  assert.equal(record.task, "ope-10-readable-names")
  assert.equal(record.path, path.join(h.home, "repos/app.wt/ope-10-readable-names"))
  assert.equal(record.branch, "task/ope-10-readable-names")
})
