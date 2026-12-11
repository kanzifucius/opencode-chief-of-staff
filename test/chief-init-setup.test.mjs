// Regression: /chief-init must register even when agent setup would throw,
// and the real command path must forward delivery so synthetic replies are visible.
import assert from "node:assert/strict"
import { access, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { formatInit } from "../src/init.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

async function boot(options, { omitPermissions = false } = {}) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-init-setup-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const agents = {}
  const tools = {}
  const hooks = {}
  const synthetics = []
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => {
    warnings.push(args.map(String).join(" "))
    warn(...args)
  }
  try {
    await plugin.setup({
      location: { directory: home },
      options,
      model: { list: async () => ({ data: [] }) },
      agent: {
        list: async () => ({ data: [] }),
        transform: async (edit) =>
          edit({
            update: (id, change) => {
              agents[id] ??= omitPermissions
                ? { id, mode: "all" }
                : { id, mode: "all", permissions: [{ action: "*", resource: "*", effect: "allow" }] }
              change(agents[id])
            },
            default: () => {},
          }),
      },
      tool: {
        transform: async (edit) => edit({ add: (tool) => (tools[tool.name] = tool) }),
        hook: async (name, cb) => (hooks[name] = cb),
      },
      command: {
        transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }),
      },
      permission: { assert: async () => {} },
      session: {
        hook: async (name, cb) => (hooks[name] = cb),
        move: async () => {},
        get: async () => ({ location: { directory: home } }),
        update: async () => {},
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
  return { home, commands, agents, tools, warnings, synthetics }
}

test("nullish paths.* still registers /chief-init and runs init", async () => {
  const { home, commands } = await boot({ paths: { areas: null, wiki: null } })
  assert.deepEqual(Object.keys(commands).sort(), ["chief-close", "chief-init"])
  await commands["chief-init"].execute({ sessionID: "chief", prompt: { text: "" }, delivery: "steer" })
  await access(path.join(home, ".chief"))
  await access(path.join(home, ".opencode", "agents", "chief.md"))
})

test("missing agent.permissions still registers /chief-init", async () => {
  const { commands, agents } = await boot({}, { omitPermissions: true })
  assert.deepEqual(Object.keys(commands).sort(), ["chief-close", "chief-init"])
  assert.ok(Array.isArray(agents.chief?.permissions))
  assert.ok(agents.chief.permissions.length > 0)
})

test("features.init false still omits the command", async () => {
  const { commands } = await boot({ features: { init: false } })
  assert.deepEqual(Object.keys(commands), [])
})

test("chief-init real path forwards delivery to session.synthetic", async () => {
  const { commands, synthetics } = await boot({})
  assert.ok(commands["chief-init"], "chief-init must be registered")
  await commands["chief-init"].execute({
    sessionID: "ses_chief",
    prompt: { text: "" },
    delivery: "steer",
  })
  assert.equal(synthetics.length, 1)
  assert.equal(synthetics[0].sessionID, "ses_chief")
  assert.equal(synthetics[0].delivery, "steer")
  assert.match(synthetics[0].text, /Chief of staff home initialised/)
  assert.match(synthetics[0].text, /Created:/)
})

test("chief-init re-run reports already initialised instead of looking like a silent no-op", async () => {
  const { home, commands, synthetics } = await boot({})
  await commands["chief-init"].execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: "queue" })
  await access(path.join(home, ".chief"))
  await commands["chief-init"].execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: "queue" })
  assert.equal(synthetics.length, 2)
  assert.equal(synthetics[1].delivery, "queue")
  assert.match(synthetics[1].text, /already initialised/i)
  assert.match(synthetics[1].text, /Created: \(nothing new\)/)
  assert.match(synthetics[1].text, /Already present:/)
})

test("formatInit headline marks a full skip as already initialised", () => {
  const text = formatInit({
    created: [],
    skipped: [".chief/", "wiki/"],
    notes: [],
    stateDir: ".chief",
  })
  assert.match(text, /already initialised/i)
  assert.match(text, /Created: \(nothing new\)/)
  assert.match(text, /Already present: \.chief\/, wiki\//)
})
