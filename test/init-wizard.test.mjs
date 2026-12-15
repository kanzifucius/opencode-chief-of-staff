// Bare /chief-init is a chat prompt and writes nothing. Flagged runs still write.
import assert from "node:assert/strict"
import { mkdtemp, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { exists } from "../src/store/paths.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

async function boot(form, extra = {}) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-wizard-")))
  await writeFile(path.join(home, "opencode.jsonc"), extra.config ?? "{}\n")
  const commands = {}
  const synthetics = []
  const prompts = []
  const titles = []
  const forms = []
  await plugin.setup({
    location: { directory: home },
    options: { formTimeoutMs: extra.formTimeoutMs },
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) =>
        edit({
          update: (id, change) => change({ id, mode: "all", permissions: [] }),
          default: () => {},
        }),
    },
    tool: { transform: async (edit) => edit({ add: () => {} }), hook: async () => {} },
    command: { transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }) },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      synthetic: async (input) => {
        synthetics.push(input)
      },
      prompt: async (input) => {
        prompts.push(input)
      },
      form: {
        create: async (input) => {
          titles.push(input.title)
          forms.push(input)
          return { id: `frm_${titles.length}` }
        },
        get: form ?? (async () => ({
          state: {
            status: "answered",
            answer: { scope: "local", permissions: "keep", confirm: "write", mode: "skip", area: "sample", profile: "keep" },
          },
        })),
      },
    },
  })
  return { home, commands, synthetics, prompts, titles, forms }
}

test("bare chief-init prompts in chat and writes nothing", async () => {
  const { home, commands, prompts, titles } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "" }, delivery: "steer" })
  assert.deepEqual(titles, [])
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionID, "ses")
  assert.equal(prompts[0].delivery, "steer")
  assert.match(prompts[0].text, /Do not call the question tool/)
  assert.match(prompts[0].text, /do not open a form/)
  assert.match(prompts[0].text, /\/chief-init --no-ask --permissions keep --scope local/)
  assert.match(prompts[0].text, /brief_ensure/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), false)
})

test("--ask alone is the same chat prompt", async () => {
  const { home, commands, prompts, titles } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "--ask" }, delivery: "queue" })
  assert.deepEqual(titles, [])
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].delivery, "queue")
  assert.match(prompts[0].text, /\/chief-init --no-ask --permissions keep --scope local/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), false)
})

test("--yes still installs without the wizard forms", async () => {
  const { home, commands, titles } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "--yes" }, delivery: "steer" })
  assert.deepEqual(titles, [])
  assert.equal(await exists(path.join(home, "wiki/index.md")), true)
})
