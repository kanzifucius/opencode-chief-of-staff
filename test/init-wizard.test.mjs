// Bare /chief-init asks three forms, previews the plan, and writes only after confirm.
// A cancel writes nothing. Flagged runs stay on the formless path.
import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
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
  return { home, commands, synthetics, titles, forms }
}

test("bare chief-init previews the plan and writes after confirm", async () => {
  const { home, commands, synthetics, titles, forms } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "" }, delivery: "steer" })
  assert.deepEqual(titles, [
    "Permission rules",
    "Where and what to install",
    "Write this install?",
  ])
  assert.ok(forms.every((form) => form.metadata?.kind === "question"))
  const texts = synthetics.map((item) => item.text)
  assert.ok(texts.some((text) => /Would create/.test(text)))
  assert.ok(texts.some((text) => /Writing the confirmed install/.test(text)))
  assert.match(synthetics.at(-1).text, /Chief of staff home initialised/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), true)
  assert.doesNotMatch(await readFile(path.join(home, "opencode.jsonc"), "utf8"), /"profile"/)
})

test("confirm skip-write leaves the disk unchanged", async () => {
  const { home, commands, synthetics } = await boot(async () => ({
    state: { status: "answered", answer: { scope: "local", confirm: "skip-write", permissions: "keep" } },
  }))
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /Nothing was written/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), false)
})

test("a wizard timeout writes nothing", async () => {
  const { home, commands, synthetics } = await boot(async () => ({ state: { status: "pending" } }), { formTimeoutMs: 50 })
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /timed out/i)
  assert.match(synthetics.at(-1).text, /Nothing was written/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), false)
})

test("unticking pr-creator writes no pr-creator file", async () => {
  const config = '{\n  "plugins": [{ "package": "opencode-chief-of-staff", "options": { "features": { "init": true } } }]\n}\n'
  const { home, commands } = await boot(async () => ({
    state: {
      status: "answered",
      answer: {
        scope: "local",
        permissions: "keep",
        confirm: "write",
        mode: "skip",
        area: "sample",
        profile: "keep",
        agents: ["chief", "scout", "worker", "reviewer"],
      },
    },
  }), { config })
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "" }, delivery: "steer" })
  assert.equal(await exists(path.join(home, ".opencode/agents/chief.md")), true)
  assert.equal(await exists(path.join(home, ".opencode/agents/pr-creator.md")), false)
  assert.match(await readFile(path.join(home, "opencode.jsonc"), "utf8"), /"prCreator": false/)
})

test("--yes still installs without the wizard forms", async () => {
  const { home, commands, titles } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "--yes" }, delivery: "steer" })
  assert.deepEqual(titles, [])
  assert.equal(await exists(path.join(home, "wiki/index.md")), true)
})
