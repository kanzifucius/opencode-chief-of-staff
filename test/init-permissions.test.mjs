import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { agentSpecs } from "../src/agents/prompts.ts"
import { resolveConfig } from "../src/config/resolve.ts"
import { lastMatch, parseInitRequest } from "../src/init/permissions-write.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

async function boot() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "init-permissions-")))
  await writeFile(path.join(home, "package.json"), JSON.stringify({ name: "app", scripts: { test: "node --test", build: "tsc -p ." } }))
  await writeFile(path.join(home, "package-lock.json"), "{}\n")
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  const warn = console.warn
  console.warn = () => {}
  try {
    await plugin.setup({
      location: { directory: home },
      options: { features: { areas: false } },
      model: { list: async () => ({ data: [] }) },
      agent: {
        list: async () => ({ data: [] }),
        transform: async (edit) =>
          edit({
            update: () => {},
            default: () => {},
          }),
      },
      tool: {
        transform: async (edit) => edit({ add: () => {} }),
        hook: async () => {},
      },
      command: { transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }) },
      permission: { assert: async () => {} },
      session: {
        hook: async () => {},
        move: async () => {},
        get: async () => ({ location: { directory: home } }),
        synthetic: async (input) => {
          synthetics.push(input)
        },
        form: {
          create: async () => ({ id: "frm_test" }),
          get: async () => ({ state: { status: "answered", answer: { scope: "local" } } }),
        },
      },
    })
  } finally {
    console.warn = warn
  }
  return { home, commands, synthetics }
}

function rulesFromFile(text) {
  const rules = []
  for (const line of text.split(/\r?\n/)) {
    const match = /action:\s*([^,]+),\s*resource:\s*("(?:\\.|[^"])*"|[^,]+),\s*effect:\s*(allow|deny|ask)/.exec(line)
    if (!match) continue
    const resource = match[2].startsWith("\"") ? JSON.parse(match[2]) : match[2].trim()
    rules.push({ action: match[1].trim(), resource, effect: match[3] })
  }
  return rules
}

test("init flags parse together and an unknown flag is an error", () => {
  const parsed = parseInitRequest("merge --permissions accept --scope local --dry-run")
  assert.equal(parsed.mode, "merge")
  assert.equal(parsed.permissions, "accept")
  assert.equal(parsed.scope, "local")
  assert.equal(parsed.dryRun, true)
  assert.match(parseInitRequest("--wat").error ?? "", /Unknown \/chief-init flag/)
  assert.equal(parseInitRequest("--yes").permissions, "accept")
})

test("a non-interactive init prints the proposal and does not write new permission rules", async () => {
  const { home, commands, synthetics } = await boot()
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "--no-ask --permissions keep --scope local" },
    delivery: "steer",
  })
  const text = synthetics.at(-1).text
  assert.match(text, /Permission proposal/)
  const worker = await readFile(path.join(home, ".opencode/agents/worker.md"), "utf8")
  assert.doesNotMatch(worker, /npm \*/)
  const config = await readFile(path.join(home, "opencode.jsonc"), "utf8")
  assert.doesNotMatch(config, /"permissions"/)
})

test("--permissions accept writes role rules and the permissions block without a form", async () => {
  const { home, commands, synthetics } = await boot()
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "--permissions accept --scope local --no-ask" },
    delivery: "steer",
  })
  assert.match(synthetics.at(-1).text, /Permission proposal/)
  const worker = await readFile(path.join(home, ".opencode/agents/worker.md"), "utf8")
  const scout = await readFile(path.join(home, ".opencode/agents/scout.md"), "utf8")
  const reviewer = await readFile(path.join(home, ".opencode/agents/reviewer.md"), "utf8")
  const creator = await readFile(path.join(home, ".opencode/agents/pr-creator.md"), "utf8")
  assert.match(worker, /action: shell, resource: "\*", effect: allow/)
  assert.match(scout, /action: edit, resource: "\*", effect: deny/)
  assert.match(reviewer, /npm \*/)
  assert.match(reviewer, /cargo \*/)
  assert.doesNotMatch(scout, /npm \*/)
  assert.doesNotMatch(creator, /gh pr create \*/)
  assert.match(creator, /git push --force \*/)
  const config = await readFile(path.join(home, "opencode.jsonc"), "utf8")
  assert.match(config, /"source": "detected"/)
  assert.match(config, /"pr-creator"/)

  const cfg = resolveConfig({})
  const host = [{ action: "*", resource: "*", effect: "allow" }]
  const workerRules = [...host, ...agentSpecs(cfg).find((spec) => spec.id === "worker").permissions, ...rulesFromFile(worker)]
  assert.equal(lastMatch(workerRules, "shell", "npm test"), "allow")
  assert.equal(lastMatch(workerRules, "shell", "npm publish"), "allow")
  assert.equal(lastMatch(workerRules, "shell", "curl https://example.test"), "allow")
  assert.equal(lastMatch(workerRules, "shell", "git commit -m done"), "allow")
  assert.equal(lastMatch(workerRules, "shell", "rm -rf build"), "deny")
  assert.equal(lastMatch(workerRules, "shell", "sudo npm test"), "deny")
  const creatorRules = [...host, ...agentSpecs(cfg).find((spec) => spec.id === "pr-creator").permissions, ...rulesFromFile(creator)]
  assert.equal(lastMatch(creatorRules, "shell", "git push origin feat/task"), "allow")
  assert.equal(lastMatch(creatorRules, "shell", "git push --force origin feat/task"), "deny")
  assert.equal(lastMatch(creatorRules, "shell", "git push origin main"), "deny")
  assert.equal(lastMatch(creatorRules, "shell", "gh pr create --draft"), "deny")
  assert.equal(lastMatch(creatorRules, "edit", "src/index.ts"), "deny")
})

test("--dry-run writes nothing", async () => {
  const { home, commands, synthetics } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "--dry-run" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /Dry run/)
  assert.match(synthetics.at(-1).text, /Would create/)
  assert.match(synthetics.at(-1).text, /npm \*/)
  assert.doesNotMatch(synthetics.at(-1).text, /Detection:/)
  await assert.rejects(readFile(path.join(home, ".opencode/agents/chief.md"), "utf8"))
})

test("--no-ask without a permissions flag fails and writes nothing", async () => {
  const { home, commands, synthetics } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "--no-ask --scope local" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /--no-ask needs --permissions/)
  await assert.rejects(readFile(path.join(home, ".chief"), "utf8"))
})

test("overwrite keeps a user permission line the proposal would drop", async () => {
  const { home, commands } = await boot()
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "--permissions accept --scope local --no-ask" },
    delivery: "steer",
  })
  const workerPath = path.join(home, ".opencode/agents/worker.md")
  const current = await readFile(workerPath, "utf8")
  const custom = current.replace("permissions:\n", "permissions:\n  - { action: shell, resource: \"make deploy *\", effect: ask }\n")
  await writeFile(workerPath, custom)
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "overwrite --permissions accept --scope local --no-ask" },
    delivery: "steer",
  })
  const after = await readFile(workerPath, "utf8")
  assert.match(after, /make deploy \*/)
})

test("a re-run under skip prints a diff and leaves the agent file unchanged", async () => {
  const { home, commands, synthetics } = await boot()
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "--permissions accept --scope local --no-ask" },
    delivery: "steer",
  })
  const workerPath = path.join(home, ".opencode/agents/worker.md")
  const before = await readFile(workerPath, "utf8")
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "skip --permissions strict --scope local --no-ask" },
    delivery: "steer",
  })
  assert.equal(await readFile(workerPath, "utf8"), before)
  assert.match(synthetics.at(-1).text, /does not change permission rules/)
})
