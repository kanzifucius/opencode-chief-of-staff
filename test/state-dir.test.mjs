// stateDir resolution: .chief by default, explicit override, gitignore.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { ensureHome } from "../src/init/command.ts"
import { openStore } from "../src/store/paths.ts"

const exists = (p) => readFile(p).then(() => true, () => false)

async function emptyHome() {
  const home = await mkdtemp(path.join(tmpdir(), "chief-state-dir-"))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  return home
}

test("stateDirOf defaults to .chief when unset", () => {
  assert.equal(stateDirOf(resolveConfig(undefined)), ".chief")
  assert.equal(stateDirOf(resolveConfig({ paths: { stateDir: "var/run" } })), "var/run")
  assert.equal(stateDirOf(resolveConfig({ paths: { stateDir: "var/run/" } })), "var/run")
})

test("ensureHome creates .chief and adds it to .gitignore without duplicating lines", async () => {
  const home = await emptyHome()
  await writeFile(path.join(home, ".gitignore"), "repos/\n# keep me\n")
  const store = openStore(home, stateDirOf(resolveConfig(undefined)))
  const first = await ensureHome(home, store, resolveConfig({ paths: { stateDir: store.stateDir } }))
  assert.equal(store.stateDir, ".chief")
  assert.equal(await exists(path.join(home, ".chief/sessions/_template.md")), true)
  assert.equal(await exists(path.join(home, "state")), false)
  const ignore = await readFile(path.join(home, ".gitignore"), "utf8")
  assert.match(ignore, /^repos\/$/m)
  assert.match(ignore, /^\.chief\/$/m)
  assert.match(ignore, /# keep me/)
  assert.equal(ignore.split(/\r?\n/).filter((line) => line === ".chief/").length, 1)
  assert.ok(first.steps.some((step) => step.file === ".chief/" && step.action === "created"))

  const again = await ensureHome(home, store, resolveConfig({ paths: { stateDir: store.stateDir } }))
  const ignoreAgain = await readFile(path.join(home, ".gitignore"), "utf8")
  assert.equal(ignoreAgain, ignore)
  assert.equal(ignoreAgain.split(/\r?\n/).filter((line) => line === ".chief/").length, 1)
  assert.equal(again.steps.find((step) => step.file === ".gitignore").action, "unchanged")
})

