import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { openChiefDb, migrateJsonKinds, dbLoad } from "../src/store/db.ts"
import { recoverProject } from "../src/store/recover.ts"
import { renderTask, taskSnapshot } from "../src/store/task-codec.ts"
import { plantTaskFile, worktreePath } from "./folder-fixture.mjs"
import { readFile } from "node:fs/promises"

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()

test("adopting a git worktree records the main checkout as the clone", async () => {
  const { left: store } = await independentStores()
  const clone = await realpath(await mkdtemp(path.join(tmpdir(), "adopt-clone-")))
  git(clone, "init", "-q", "-b", "main")
  git(clone, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init")
  const tree = path.join(clone + ".wt-adopt")
  git(clone, "worktree", "add", "-q", "-b", "cos/adopt", tree)
  const file = taskSnapshot({
    task: "adopt-me", title: "Adopt", status: "queued", updated: "2026-01-01T00:00:00.000Z",
    body: "# adopt\n", doneWhen: "`npm test`", ac: "Ships.", worktree: await realpath(tree), branch: "cos/adopt", repo: "demo",
  })
  await plantTaskFile(store, file, renderTask(file))
  await recoverProject(store, { action: "worktree" }, async () => undefined)
  const saved = JSON.parse(await readFile(await worktreePath(store, "adopt-me"), "utf8"))
  assert.equal(saved.clone, clone)
  assert.equal(saved.repo, "demo")
})

test("migrating loose JSON twice, or over an existing row, does not throw", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "migrate-"))
  const db = openChiefDb(path.join(dir, "chief.sqlite"))
  const file = (...parts) => path.join(dir, ...parts)
  await mkdir(file("closures"), { recursive: true })
  await writeFile(file("closures", "a.json"), JSON.stringify({ n: 1 }))
  await Promise.all([migrateJsonKinds(db, file), migrateJsonKinds(db, file)])
  assert.deepEqual(dbLoad(db, "closures", "a"), { n: 1 })
  await writeFile(file("closures", "a.json"), JSON.stringify({ n: 2 }))
  await migrateJsonKinds(db, file)
  assert.deepEqual(dbLoad(db, "closures", "a"), { n: 1 })
})
