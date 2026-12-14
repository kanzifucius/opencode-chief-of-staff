import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { formatInitPlan, planInit } from "../src/init/plan.ts"
import { initAt } from "../src/init/command.ts"
import { openStore } from "../src/store/paths.ts"

async function freshHome(kind) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "init-plan-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  if (kind === "found") {
    await writeFile(
      path.join(home, "package.json"),
      JSON.stringify({ name: "app", scripts: { test: "node --test", build: "tsc -p ." } }),
    )
    await writeFile(path.join(home, "package-lock.json"), "{}\n")
  }
  if (kind === "ambiguous") {
    await writeFile(path.join(home, "package.json"), JSON.stringify({ name: "app", scripts: { test: "node --test" } }))
    await writeFile(path.join(home, "package-lock.json"), "{}\n")
    await writeFile(path.join(home, "yarn.lock"), "# yarn\n")
  }
  return home
}

async function listing(root) {
  const out = []
  async function walk(dir, rel) {
    const names = await readdir(dir, { withFileTypes: true })
    for (const entry of names) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      out.push(entry.isDirectory() ? `${next}/` : next)
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), next)
    }
  }
  await walk(root, "")
  return out.sort()
}

function planFor(home, extra = {}) {
  const cfg = resolveConfig({ features: { areas: true } })
  return planInit({
    here: home,
    home,
    store: openStore(home, ".chief"),
    cfg,
    mode: extra.mode ?? "skip",
    scope: extra.scope ?? "local",
    permissions: extra.permissions ?? "keep",
  })
}

test("a found project plans the skeleton and writes nothing", async () => {
  const home = await freshHome("found")
  const before = await listing(home)
  const plan = await planFor(home)
  assert.equal(plan.detection.status, "found")
  assert.ok(plan.detection.commands.test.some((command) => command.includes("test")))
  assert.match(plan.proposal, /Permission proposal/)
  assert.ok(plan.created.some((item) => item === ".chief/" || item.startsWith(".chief/")))
  assert.ok(plan.created.some((item) => item.includes("chief.md")))
  assert.ok(plan.untouched.some((item) => item.startsWith("wiki")))
  assert.deepEqual(await listing(home), before)
  const text = formatInitPlan(plan)
  assert.match(text, /Would create/)
  assert.match(text, /Would leave/)
  assert.match(text, /Untouched/)
})

test("a strict project plans no project commands", async () => {
  const home = await freshHome("strict")
  const plan = await planFor(home, { permissions: "accept" })
  assert.equal(plan.detection.status, "strict")
  assert.deepEqual(plan.detection.commands.build, [])
  assert.deepEqual(plan.detection.commands.test, [])
  assert.match(plan.proposal, /strict default/)
  assert.match(formatInitPlan(plan), /Would create/)
})

test("an ambiguous Node lockfile plans the strict commands", async () => {
  const home = await freshHome("ambiguous")
  const plan = await planFor(home, { permissions: "accept" })
  assert.equal(plan.detection.status, "ambiguous")
  assert.deepEqual(plan.detection.commands.test, [])
  assert.match(plan.proposal, /ambiguous/)
})

test("skip leaves an existing agent file alone", async () => {
  const home = await freshHome("found")
  const agents = path.join(home, ".opencode", "agents")
  await mkdir(agents, { recursive: true })
  const chief = path.join(agents, "chief.md")
  await writeFile(chief, "---\ndescription: kept\nmode: primary\n---\nuser prompt\n")
  const plan = await planFor(home, { mode: "skip", permissions: "accept" })
  assert.ok(plan.skipped.some((item) => item === chief || item.endsWith("chief.md")))
  assert.equal(plan.updated.some((item) => item.includes("chief.md")), false)
  assert.equal(await readFile(chief, "utf8"), "---\ndescription: kept\nmode: primary\n---\nuser prompt\n")
})

test("merge plans a missing description and does not rewrite the prompt", async () => {
  const home = await freshHome("found")
  const agents = path.join(home, ".opencode", "agents")
  await mkdir(agents, { recursive: true })
  const chief = path.join(agents, "chief.md")
  await writeFile(chief, "---\nmode: primary\n---\nuser prompt\n")
  const plan = await planFor(home, { mode: "merge" })
  assert.ok(plan.updated.some((item) => item.includes("chief.md") && item.includes("description")))
  assert.equal(await readFile(chief, "utf8"), "---\nmode: primary\n---\nuser prompt\n")
})

test("overwrite plans a backup and leaves wiki content untouched", async () => {
  const home = await freshHome("found")
  const agents = path.join(home, ".opencode", "agents")
  await mkdir(agents, { recursive: true })
  const chief = path.join(agents, "chief.md")
  await writeFile(chief, "---\ndescription: old\nmode: primary\n---\nold prompt\n")
  await mkdir(path.join(home, "wiki"), { recursive: true })
  await writeFile(path.join(home, "wiki", "index.md"), "# Mine\n")
  const plan = await planFor(home, { mode: "overwrite" })
  assert.ok(plan.backedUp.some((item) => item.endsWith("chief.md.bak")))
  assert.ok(plan.updated.some((item) => item === chief || item.endsWith("chief.md")))
  assert.ok(plan.skipped.includes("wiki/index.md") || plan.untouched.includes("wiki/index.md"))
  assert.equal(await readFile(path.join(home, "wiki", "index.md"), "utf8"), "# Mine\n")
  assert.equal(await readFile(chief, "utf8"), "---\ndescription: old\nmode: primary\n---\nold prompt\n")
})

test("the plan matches what a local skip init writes", async () => {
  const home = await freshHome("found")
  const cfg = resolveConfig({ features: { areas: false } })
  const store = openStore(home, ".chief")
  const plan = await planInit({
    here: home,
    home,
    store,
    cfg,
    mode: "skip",
    scope: "local",
    permissions: "keep",
  })
  const result = await initAt(
    home,
    store,
    cfg,
    async () => {},
    async () => "local",
    "ses",
    "skip",
    { permissions: "keep" },
  )
  const created = [...result.created].sort()
  const planned = [...plan.created].sort()
  assert.deepEqual(planned, created)
  assert.deepEqual([...plan.skipped].sort(), [...result.skipped].sort())
})
