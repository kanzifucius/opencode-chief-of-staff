import assert from "node:assert/strict"
import { mkdtemp, readFile, stat, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { ensureHome, formatInit, initCommand } from "../src/init/command.ts"
import { openStore } from "../src/store/paths.ts"

const read = (p) => readFile(p, "utf8")
const exists = (p) => readFile(p).then(() => true, () => false)

async function home(config = "{}\n") {
  const dir = await mkdtemp(path.join(tmpdir(), "chief-init-"))
  if (config !== null) await writeFile(path.join(dir, "opencode.jsonc"), config)
  return dir
}

async function run(dir, options) {
  const cfg = resolveConfig(options)
  const store = openStore(dir, stateDirOf(cfg))
  return { cfg, result: await ensureHome(dir, store, cfg) }
}

test("a fresh home is initialised with state folders, wiki, agents and default_agent", async () => {
  const dir = await home()
  const { result } = await run(dir)
  assert.match(formatInit(result), /initialised/i)
  for (const rel of [".chief/sessions", ".chief/archive", "worktrees", "wiki"]) {
    assert.equal((await stat(path.join(dir, rel))).isDirectory(), true, rel)
  }
  assert.equal(await exists(path.join(dir, ".chief/index")), false)
  assert.equal(await exists(path.join(dir, "wiki/index.md")), true)
  assert.equal(await exists(path.join(dir, ".chief/sessions/_template.md")), true)
  assert.equal(await exists(path.join(dir, "areas/billing.md")), true)
  assert.match(await read(path.join(dir, "opencode.jsonc")), /"default_agent": "chief"/)
  assert.match(await read(path.join(dir, ".gitignore")), /^worktrees\/$/m)
  assert.match(await read(path.join(dir, "opencode.jsonc")), /"watcher": \{\s*"ignore": \[\s*"worktrees\/\*\*"\s*\]/)
  for (const id of ["chief", "scout", "worker", "reviewer", "pr-creator"]) assert.equal(await exists(path.join(dir, ".opencode/agents", `${id}.md`)), true, id)
  const off = await home()
  await run(off, { agents: { prCreator: false } })
  assert.equal(await exists(path.join(off, ".opencode/agents/pr-creator.md")), false)
})

test("a rerun changes nothing and says so", async () => {
  const dir = await home()
  await run(dir)
  const { result } = await run(dir)
  assert.match(formatInit(result), /up to date/i)
  assert.equal(result.steps.every((step) => step.action === "unchanged"), true)
})

test("an existing default_agent is never changed", async () => {
  const dir = await home('{\n  "default_agent": "build"\n}\n')
  await run(dir)
  const text = await read(path.join(dir, "opencode.jsonc"))
  assert.match(text, /"default_agent": "build"/)
  assert.doesNotMatch(text, /"chief"/)
})

test("AGENTS.md and .gitignore keep user content and are merged", async () => {
  const dir = await home()
  await writeFile(path.join(dir, "AGENTS.md"), "# Mine\n\nKeep this line.\n")
  await writeFile(path.join(dir, ".gitignore"), "node_modules/\nworktrees/\n")
  await run(dir)
  await run(dir)
  const agents = await read(path.join(dir, "AGENTS.md"))
  assert.match(agents, /Keep this line\./)
  assert.match(agents, /Chief of staff/i)
  const ignore = await read(path.join(dir, ".gitignore"))
  assert.match(ignore, /node_modules\//)
  assert.equal(ignore.match(/^worktrees\/$/gm).length, 1)
  assert.equal(ignore.match(/^\.chief\/$/gm).length, 1)
})

test("packaged agent files replace an edited copy, and pr-creator is written by default", async () => {
  const dir = await home()
  await run(dir, { agents: { prCreator: true } })
  const chief = path.join(dir, ".opencode/agents/chief.md")
  const original = await read(chief)
  await writeFile(chief, "edited\n")
  const { result } = await run(dir, { agents: { prCreator: true } })
  assert.equal(await read(chief), original)
  assert.equal(result.steps.find((step) => step.file.endsWith("agents/chief.md")).action, "updated")
  assert.equal(await exists(path.join(dir, ".opencode/agents/pr-creator.md")), true)
})

test("a rerun leaves chief.sqlite and doc files alone", async () => {
  const dir = await home()
  await run(dir)
  const db = path.join(dir, ".chief/chief.sqlite")
  await writeFile(db, "keep")
  await mkdir(path.join(dir, ".chief/sessions/s1"), { recursive: true })
  await writeFile(path.join(dir, ".chief/sessions/s1/spec.md"), "mine\n")
  await run(dir)
  assert.equal(await read(db), "keep")
  assert.equal(await read(path.join(dir, ".chief/sessions/s1/spec.md")), "mine\n")
})

test("/chief-init takes no arguments", async () => {
  const dir = await home()
  const cfg = resolveConfig({})
  const store = openStore(dir, stateDirOf(cfg))
  const said = []
  const command = initCommand(dir, store, async (_id, text) => { said.push(text) }, async () => {}, cfg)
  await command.execute({ sessionID: "s", delivery: "steer", prompt: { text: "--dry-run" } })
  assert.match(said[0], /takes no arguments/)
  assert.equal(await exists(path.join(dir, "wiki/index.md")), false)
  await command.execute({ sessionID: "s", delivery: "steer", prompt: { text: "" } })
  assert.match(said[1], /initialised/i)
})

async function withHome(fn) {
  const fake = await mkdtemp(path.join(tmpdir(), "chief-init-user-"))
  const before = process.env.HOME
  process.env.HOME = fake
  try {
    return await fn(fake)
  } finally {
    process.env.HOME = before
  }
}

test("init copies the glue skills when absent, never overwrites, and warns about missing ones", async () => {
  await withHome(async () => {
    const dir = await home()
    const custom = path.join(dir, ".agents/skills/to-spec")
    await mkdir(custom, { recursive: true })
    await writeFile(path.join(custom, "SKILL.md"), "mine\n")
    const { result } = await run(dir)
    assert.equal(await read(path.join(custom, "SKILL.md")), "mine\n")
    assert.match(await read(path.join(dir, ".agents/skills/to-tickets/SKILL.md")), /ticket_approve/)
    assert.match(formatInit(result), /Skills not installed: grilling, tdd, code-review, pr, domain-modeling/)
    const again = await run(dir)
    assert.equal(again.result.steps.every((step) => step.action === "unchanged"), true)
  })
})

test("init copies the glue skills into the project even when a global copy exists", async () => {
  await withHome(async (fake) => {
    await mkdir(path.join(fake, ".agents/skills/to-spec"), { recursive: true })
    await writeFile(path.join(fake, ".agents/skills/to-spec/SKILL.md"), "global\n")
    const dir = await home()
    await run(dir)
    assert.match(await read(path.join(dir, ".agents/skills/to-spec/SKILL.md")), /spec_write/)
  })
})

test("init does not warn when the recommended skills are installed", async () => {
  await withHome(async (fake) => {
    for (const name of ["grilling", "tdd", "code-review", "pr"]) {
      await mkdir(path.join(fake, ".agents/skills", name), { recursive: true })
      await writeFile(path.join(fake, ".agents/skills", name, "SKILL.md"), "x\n")
    }
    const dir = await home()
    await mkdir(path.join(dir, ".opencode/skills/domain-modeling"), { recursive: true })
    await writeFile(path.join(dir, ".opencode/skills/domain-modeling/SKILL.md"), "x\n")
    const { result } = await run(dir)
    assert.doesNotMatch(formatInit(result), /Skills not installed/)
  })
})

const jsonc = `{
  // my settings
  "default_agent": "build", // keep me
  "watcher": {
    "ignore": [
      "dist/**", // build output
    ],
  },
  "theme": "dark"
}
`

test("watcher.ignore gets the worktrees folder in place, keeping comments and order", async () => {
  const dir = await home(jsonc)
  const { result } = await run(dir)
  const text = await read(path.join(dir, "opencode.jsonc"))
  assert.match(text, /\/\/ my settings/)
  assert.match(text, /\/\/ keep me/)
  assert.match(text, /\/\/ build output/)
  assert.match(text, /"dist\/\*\*",/)
  assert.ok(text.indexOf('"dist/**"') < text.indexOf('"worktrees/**"'))
  assert.ok(text.indexOf('"watcher"') < text.indexOf('"theme"'))
  assert.equal(text.match(/worktrees\/\*\*/g).length, 1)
  assert.equal(result.steps.find((step) => step.file === "opencode.jsonc").action, "updated")
  const again = await run(dir)
  assert.equal(await read(path.join(dir, "opencode.jsonc")), text)
  assert.equal(again.result.steps.find((step) => step.file === "opencode.jsonc").action, "unchanged")
})

test("watcher.ignore is created when the config has no watcher, and the configured folder name is used", async () => {
  const dir = await home('{\n  // keep\n  "default_agent": "chief"\n}\n')
  await run(dir, { paths: { worktrees: "trees" } })
  const text = await read(path.join(dir, "opencode.jsonc"))
  assert.match(text, /\/\/ keep/)
  assert.deepEqual(JSON.parse(text.replace(/\/\/.*$/gm, "")).watcher, { ignore: ["trees/**"] })
  assert.match(await read(path.join(dir, ".gitignore")), /^trees\/$/m)
  assert.equal((await stat(path.join(dir, "trees"))).isDirectory(), true)
})

test("a worktrees folder outside the home repo gets no ignore entries and a note", async () => {
  const dir = await home()
  const { result } = await run(dir, { paths: { worktrees: "../chief-wt-outside" } })
  const text = await read(path.join(dir, "opencode.jsonc"))
  assert.doesNotMatch(text, /watcher/)
  assert.doesNotMatch(await read(path.join(dir, ".gitignore")), /outside/)
  assert.equal(await exists(path.join(dir, "../chief-wt-outside")), false)
  assert.match(formatInit(result), /outside the home repo, so it was not added to watcher\.ignore or \.gitignore/)
})
