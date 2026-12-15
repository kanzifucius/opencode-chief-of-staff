// stateDir resolution: .chief for new installs, legacy state/ when present, explicit override, gitignore.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { initHome } from "../src/init/command.ts"
import { openStore, resolveStateDir } from "../src/store/paths.ts"
import { agentSpecs } from "../src/agents/prompts.ts"

const exists = (p) => readFile(p).then(() => true, () => false)

async function emptyHome() {
  const home = await mkdtemp(path.join(tmpdir(), "chief-state-dir-"))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  return home
}

test("stateDirOf defaults to .chief when unset", () => {
  assert.equal(stateDirOf(resolveConfig(undefined)), ".chief")
  assert.equal(stateDirOf(resolveConfig({ stateDir: "var/run" })), "var/run")
  assert.equal(stateDirOf(resolveConfig({ stateDir: "var/run/" })), "var/run")
})

test("resolveStateDir uses .chief when state/ is absent", async () => {
  const home = await emptyHome()
  assert.equal(await resolveStateDir(home, resolveConfig(undefined)), ".chief")
})

test("resolveStateDir keeps legacy state/ when it already exists and stateDir is unset", async () => {
  const home = await emptyHome()
  await mkdir(path.join(home, "state", "tasks"), { recursive: true })
  assert.equal(await resolveStateDir(home, resolveConfig(undefined)), "state")
  assert.equal(await resolveStateDir(home, resolveConfig({ stateDir: "" })), "state")
})

test("an explicit stateDir wins over a legacy state/ folder", async () => {
  const home = await emptyHome()
  await mkdir(path.join(home, "state"), { recursive: true })
  assert.equal(await resolveStateDir(home, resolveConfig({ stateDir: ".chief" })), ".chief")
  assert.equal(await resolveStateDir(home, resolveConfig({ stateDir: "data/chief" })), "data/chief")
})

test("initHome creates .chief and adds it to .gitignore without duplicating lines", async () => {
  const home = await emptyHome()
  await writeFile(path.join(home, ".gitignore"), "repos/\n# keep me\n")
  const store = openStore(home, await resolveStateDir(home, resolveConfig(undefined)))
  const first = await initHome(store, resolveConfig({ stateDir: store.stateDir }))
  assert.equal(store.stateDir, ".chief")
  assert.equal(await exists(path.join(home, ".chief/sessions/_legacy-brief.md")), true)
  assert.equal(await exists(path.join(home, ".chief/sessions/_template.md")), true)
  assert.equal(await exists(path.join(home, "state")), false)
  const ignore = await readFile(path.join(home, ".gitignore"), "utf8")
  assert.match(ignore, /^repos\/$/m)
  assert.match(ignore, /^\.chief\/$/m)
  assert.match(ignore, /# keep me/)
  assert.equal(ignore.split(/\r?\n/).filter((line) => line === ".chief/").length, 1)
  assert.match(first.created.join(" "), /\.chief\//)

  const again = await initHome(store, resolveConfig({ stateDir: store.stateDir }))
  const ignoreAgain = await readFile(path.join(home, ".gitignore"), "utf8")
  assert.equal(ignoreAgain, ignore)
  assert.equal(ignoreAgain.split(/\r?\n/).filter((line) => line === ".chief/").length, 1)
  assert.ok(again.skipped.includes(".gitignore") || again.created.every((line) => !line.includes(".gitignore")))
})

test("initHome on a legacy state/ install keeps that folder and gitignores it", async () => {
  const home = await emptyHome()
  await mkdir(path.join(home, "state", "briefs"), { recursive: true })
  await writeFile(path.join(home, "state", "briefs", "keep.md"), "# keep\n")
  const stateDir = await resolveStateDir(home, resolveConfig(undefined))
  assert.equal(stateDir, "state")
  const store = openStore(home, stateDir)
  const result = await initHome(store, resolveConfig({ stateDir }))
  assert.equal(await exists(path.join(home, "state/sessions/_unbound/briefs/keep.md")), true)
  assert.equal(await exists(path.join(home, ".chief")), false)
  assert.match(await readFile(path.join(home, ".gitignore"), "utf8"), /^state\/$/m)
  assert.match(result.created.join(" ") + result.skipped.join(" "), /state\//)
})

test("chief permissions and prompts use the resolved stateDir", () => {
  const legacy = agentSpecs(resolveConfig({ stateDir: "state" }))
  const chief = legacy.find((spec) => spec.id === "chief")
  assert.ok(chief.permissions.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "allow"))
  assert.match(chief.prompt, /`state\/sessions\/<key>\//)
  assert.doesNotMatch(chief.prompt, /`\.chief\/briefs/)

  const next = agentSpecs(resolveConfig(undefined))
  const fresh = next.find((spec) => spec.id === "chief")
  assert.ok(fresh.permissions.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "allow"))
  assert.match(fresh.prompt, /`\.chief\/sessions\/<key>\//)
})
