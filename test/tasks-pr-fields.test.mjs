import assert from "node:assert/strict"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { taskPath } from "../src/store/layout.ts"
import { loadTask } from "../src/store/tasks.ts"
import { upsertTask } from "./folder-fixture.mjs"

test("task records round-trip pr_url, pr_number, pr_draft, branch_pushed and pr_status", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-pr-fields-"))
  const store = openStore(home, ".chief")
  await upsertTask(store, "billing-fix", {
    status: "done",
    prUrl: "https://github.com/org/app/pull/9",
    prNumber: 9,
    prDraft: true,
    prAt: "2026-04-01T12:00:00.000Z",
    branchPushed: true,
    prStatus: "blocked",
  })
  const file = await loadTask(store, "billing-fix")
  assert.equal(file?.prUrl, "https://github.com/org/app/pull/9")
  assert.equal(file?.prNumber, 9)
  assert.equal(file?.prDraft, true)
  assert.equal(file?.prAt, "2026-04-01T12:00:00.000Z")
  assert.equal(file?.branchPushed, true)
  assert.equal(file?.prStatus, "blocked")
  assert.equal(file?.status, "done")
  const body = await readFile(await taskPath(store, "billing-fix"), "utf8")
  assert.match(body, /^pr_url: https:\/\/github.com\/org\/app\/pull\/9$/m)
  assert.match(body, /^pr_number: 9$/m)
  assert.match(body, /^pr_draft: true$/m)
  assert.match(body, /^branch_pushed: true$/m)
  assert.match(body, /^pr_status: blocked$/m)
  assert.match(body, /^status: done$/m)
})
