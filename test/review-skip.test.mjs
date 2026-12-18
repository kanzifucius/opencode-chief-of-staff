import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { fullHost, git } from "./harness.mjs"

async function readyTask(h, task) {
  await h.doc(task, `# ${task}\nProblem: ship the check\nSolution: app\nDone when: \`node -e "process.exit(0)"\`\n`)
  await h.worktree({ task, repo: "app" })
  const tree = path.join(h.home, "worktrees/app", task)
  await writeFile(path.join(tree, "note.txt"), "work\n")
  git(tree, "add", "note.txt")
  git(tree, "commit", "-q", "-m", "work")
  return tree
}

const skip = (h, input) => h.tools.task_review_skip.execute(input)

test("skipping review needs a non-empty reason", async () => {
  const h = await fullHost({ continuation: false })
  await readyTask(h, "S-1")
  await assert.rejects(skip(h, { task: "S-1" }), /reason is required/)
  await assert.rejects(skip(h, { task: "S-1", reason: "   " }), /reason is required/)
  await assert.rejects(skip(h, { task: "nope-1", reason: "typo" }), /No task record/)
})

test("a skipped task closes without review and shows the reason", async () => {
  const h = await fullHost({ continuation: false })
  const tree = await readyTask(h, "S-2")
  const there = await h.boot(tree)
  const impl = await h.start(await h.delegate("worker", "[impl] S-2 check"))
  await h.submit(impl, "S-2", "done")
  await h.idle(there, impl)
  assert.match(await h.taskFile("S-2"), /^status: in-review$/m)

  await assert.rejects(h.close({ task: "S-2" }), /finished review|Close does not delete/)
  const out = await skip(h, { task: "S-2", reason: "  typo in README  " })
  assert.match(out.content, /Review skipped for S-2: typo in README/)
  const file = await h.taskFile("S-2")
  assert.match(file, /^status: done$/m)
  assert.match(file, /^review_skipped: typo in README$/m)
  assert.match(await h.status({ task: "S-2" }), /review skipped: typo in README/)

  await assert.rejects(h.close({ task: "S-2" }), /task_verify/)
  assert.match(await h.verify({ task: "S-2" }), /^Verify: pass/)
  // Past every review and verify gate; only the unmerged branch is left.
  await assert.rejects(h.close({ task: "S-2" }), /Branch task\/S-2 is not merged/)
})

test("a task that was not skipped still needs review to close", async () => {
  const h = await fullHost({ continuation: false })
  const tree = await readyTask(h, "S-3")
  const there = await h.boot(tree)
  const impl = await h.start(await h.delegate("worker", "[impl] S-3 check"))
  await h.submit(impl, "S-3", "done")
  await h.idle(there, impl)
  await upsertTask(openStore(h.home, h.stateDir), "S-3", { status: "done" })
  await h.verify({ task: "S-3" })
  await assert.rejects(h.close({ task: "S-3" }), /\[review\/standards\] S-3 and \[review\/spec\] S-3/)
})

test("skip is refused once a review has started, and clear restores the gate", async () => {
  const h = await fullHost({ continuation: false })
  const tree = await readyTask(h, "S-4")
  const there = await h.boot(tree)
  const impl = await h.start(await h.delegate("worker", "[impl] S-4 check"))
  await h.submit(impl, "S-4", "done")
  await h.idle(there, impl)
  await h.reviewBoth(there, "S-4")
  await assert.rejects(skip(h, { task: "S-4", reason: "tiny" }), /review has already started/)

  await readyTask(h, "S-5")
  await skip(h, { task: "S-5", reason: "comment only" })
  await assert.rejects(async () => h.start(await h.delegate("reviewer", "[review/standards] S-5 look")), /Review was skipped for S-5: comment only/)
  const cleared = await skip(h, { task: "S-5", clear: true })
  assert.match(cleared.content, /Cleared the review skip/)
  assert.doesNotMatch(await h.taskFile("S-5"), /review_skipped/)
  assert.match((await skip(h, { task: "S-5", clear: true })).content, /not skipped/)
})

test("explain shows the skip and stops asking for review axes", async () => {
  const { reviewRuleLines } = await import("../src/policy/explain.ts")
  const rules = reviewRuleLines({ reviewSkipped: "typo only", verify: "pass" }).join("\n")
  assert.match(rules, /review skipped: typo only/)
  assert.doesNotMatch(rules, /Send \[review\/standards\]/)
  assert.doesNotMatch(rules, /Pending axes/)

  const h = await fullHost({ continuation: false })
  await readyTask(h, "S-6")
  await skip(h, { task: "S-6", reason: "docs only" })
  const { taskExplain } = await import("../src/tools/explain.ts")
  const { resolveConfig } = await import("../src/config/resolve.ts")
  const text = await taskExplain(resolveConfig({}), openStore(h.home, h.stateDir), "S-6", "chief")
  assert.match(text, /review skipped: docs only/)
  assert.doesNotMatch(text, /\[review\/standards\] S-6/)
})

test("an older tasks table gains the skip columns", async () => {
  const { DatabaseSync } = await import("node:sqlite")
  const { migrateTaskColumns } = await import("../src/store/task-db.ts")
  const db = new DatabaseSync(":memory:")
  db.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, gen TEXT, rev INTEGER, status TEXT)")
  migrateTaskColumns(db)
  migrateTaskColumns(db)
  const names = db.prepare("PRAGMA table_info(tasks)").all().map(row => row.name)
  assert.ok(names.includes("review_skipped") && names.includes("review_skipped_at"))
})
