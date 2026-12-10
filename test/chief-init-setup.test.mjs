// Regression: /chief-init must register even when agent setup would throw.
import assert from "node:assert/strict"
import { access, mkdtemp, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"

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
        synthetic: async () => {},
        form: {
          create: async () => ({ id: "f" }),
          get: async () => ({ state: { status: "answered", answer: { scope: "local" } } }),
        },
      },
    })
  } finally {
    console.warn = warn
  }
  return { home, commands, agents, tools, warnings }
}

test("nullish paths.* still registers /chief-init and runs init", async () => {
  const { home, commands } = await boot({ paths: { areas: null, wiki: null } })
  assert.deepEqual(Object.keys(commands).sort(), ["chief-close", "chief-init"])
  await commands["chief-init"].execute({ sessionID: "chief" })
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
