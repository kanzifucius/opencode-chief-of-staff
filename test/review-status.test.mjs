import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { statusAfterRun } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"
import { fullHost, git } from "./harness.mjs"

test("a finished review does not restore needs-decision from the implement claim", () => {
  const open = { task: "T-1", status: "needs-decision", updated: "", body: "" }
  assert.equal(statusAfterRun(open, "needs-decision", "impl", false, true), "needs-decision")
  const reviewing = { ...open, status: "in-review", label: "review" }
  assert.equal(statusAfterRun(reviewing, "needs-decision", "review", true, true), "in-review")
  assert.equal(statusAfterRun(reviewing, "done", "review", true, true), "done")
  assert.equal(statusAfterRun(reviewing, "blocked", "review", true, true), "blocked")
  const finished = { ...reviewing, review: "finished", status: "in-review" }
  assert.equal(statusAfterRun(finished, "needs-decision", "impl", false, true), "in-review")
})

async function readyTask(h, task) {
  await h.doc(task, `# ${task}\nProblem: ship the check\nSolution: app\nDone when: \`node -e "process.exit(0)"\`\n`)
  await h.worktree({ task, repo: "app" })
  const tree = path.join(h.home, "worktrees/app", task)
  await writeFile(path.join(tree, "note.txt"), "work\n")
  git(tree, "add", "note.txt")
  git(tree, "commit", "-q", "-m", "work")
  return tree
}

test("review idle and task_status leave a finished review off needs-decision", async () => {
  const h = await fullHost({ continuation: false, prPush: "allow" })
  const tree = await readyTask(h, "T-1")
  const there = await h.boot(tree)
  const impl = await h.start(await h.delegate("worker", "[impl] T-1 check"))
  await h.submit(impl, "T-1", "needs-decision")
  await h.idle(there, impl)
  assert.match(await h.taskFile("T-1"), /^status: needs-decision$/m)

  await h.reviewBoth(there, "T-1")
  const after = await h.taskFile("T-1")
  assert.match(after, /^review: finished$/m)
  assert.match(after, /^findings: pending$/m)
  assert.doesNotMatch(after, /^status: needs-decision$/m)
  assert.match(after, /^status: in-review$/m)
  assert.match(await h.status({ task: "T-1" }), /\tin-review\t/)
  assert.doesNotMatch(await h.taskFile("T-1"), /^status: needs-decision$/m)

  await h.findings({ task: "T-1", findings: "none" })
  assert.match(await h.verify({ task: "T-1" }), /^Verify: pass/)
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "needs-decision" })
  await assert.rejects(
    h.tools.task_pr.execute({ task: "T-1", dryRun: true }),
    /needs-decision[\s\S]*Settle the decision[\s\S]*task_status[\s\S]*Ask the user before you pass force/,
  )
  await upsertTask(store, "T-1", { status: "in-review" })
  const out = await h.tools.task_pr.execute({ task: "T-1", dryRun: true })
  assert.match(out.content, /PR \(dry-run\): T-1/)
  assert.match(await h.taskFile("T-1"), /^status: in-review$/m)
})

test("a done submission after review leaves the task done", async () => {
  const h = await fullHost({ continuation: false })
  const tree = await readyTask(h, "T-2")
  const there = await h.boot(tree)
  const impl = await h.start(await h.delegate("worker", "[impl] T-2 check"))
  await h.submit(impl, "T-2", "done")
  await h.idle(there, impl)
  assert.match(await h.taskFile("T-2"), /^status: in-review$/m)
  await h.reviewBoth(there, "T-2")
  assert.match(await h.taskFile("T-2"), /^status: done$/m)
  assert.match(await h.status({ task: "T-2" }), /\tdone\t/)
})
