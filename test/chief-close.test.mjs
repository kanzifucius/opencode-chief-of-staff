// Regression: /chief-close must always reply (delivery forwarded), accept prompt task ids,
// and /chief close (space) must dispatch to the same handler.
import assert from "node:assert/strict"
import { mkdtemp, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { CLOSE_NO_TASK_MESSAGE, parseCloseArgs } from "../src/close.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

async function boot(options = {}, formAnswer = { task: "", outcome: "", force: "no" }) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-close-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  await plugin.setup({
    location: { directory: home },
    options,
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) =>
        edit({
          update: (_id, change) => {
            change({ id: _id, mode: "all", permissions: [{ action: "*", resource: "*", effect: "allow" }] })
          },
          default: () => {},
        }),
    },
    tool: {
      transform: async (edit) => edit({ add: () => {} }),
      hook: async () => {},
    },
    command: {
      transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }),
    },
    permission: { assert: async () => {} },
    session: {
      hook: async () => {},
      move: async () => {},
      get: async () => ({ location: { directory: home } }),
      update: async () => {},
      synthetic: async (input) => {
        synthetics.push(input)
      },
      form: {
        create: async () => ({ id: "frm_close" }),
        get: async () => ({ state: { status: "answered", answer: formAnswer } }),
      },
    },
  })
  return { home, commands, synthetics }
}

test("parseCloseArgs reads task, outcome and force from prompt text", () => {
  assert.equal(parseCloseArgs(""), undefined)
  assert.equal(parseCloseArgs("force"), undefined)
  assert.deepEqual(parseCloseArgs("T-1"), { task: "T-1", outcome: undefined, force: false })
  assert.deepEqual(parseCloseArgs("billing-fix Merged the PR force"), {
    task: "billing-fix",
    outcome: "Merged the PR",
    force: true,
  })
  assert.deepEqual(parseCloseArgs("T-2 --force"), { task: "T-2", outcome: undefined, force: true })
})

test("chief-close registers alongside chief dispatcher", async () => {
  const { commands } = await boot()
  assert.deepEqual(Object.keys(commands).sort(), ["chief", "chief-close", "chief-init"])
})

test("chief-close with no args replies immediately then reports missing task id (delivery forwarded)", async () => {
  const { commands, synthetics } = await boot({}, { task: "", outcome: "", force: "no" })
  await commands["chief-close"].execute({
    sessionID: "ses_close",
    prompt: { text: "" },
    delivery: "steer",
  })
  assert.ok(synthetics.length >= 2)
  assert.equal(synthetics[0].delivery, "steer")
  assert.match(synthetics[0].text, /Asking which task to close/)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).text, CLOSE_NO_TASK_MESSAGE)
})

test("chief-close with prompt task id skips the form and reports why close failed", async () => {
  const { commands, synthetics } = await boot()
  await commands["chief-close"].execute({
    sessionID: "ses_t",
    prompt: { text: "T-missing" },
    delivery: "queue",
  })
  assert.equal(synthetics.length, 1)
  assert.equal(synthetics[0].delivery, "queue")
  assert.match(synthetics[0].text, /No task record for T-missing|nothing to close/i)
  assert.doesNotMatch(synthetics[0].text, /Asking which task/)
})

test("/chief close forwards to chief-close with delivery", async () => {
  const { commands, synthetics } = await boot()
  assert.ok(commands.chief)
  await commands.chief.execute({
    sessionID: "ses_space",
    prompt: { text: "close T-gone" },
    delivery: "steer",
  })
  assert.equal(synthetics.length, 1)
  assert.equal(synthetics[0].delivery, "steer")
  assert.match(synthetics[0].text, /No task record for T-gone|nothing to close/i)
})

test("/chief without a subcommand reports usage with delivery", async () => {
  const { commands, synthetics } = await boot()
  await commands.chief.execute({
    sessionID: "ses_help",
    prompt: { text: "" },
    delivery: "queue",
  })
  assert.equal(synthetics.length, 1)
  assert.equal(synthetics[0].delivery, "queue")
  assert.match(synthetics[0].text, /Unknown \/chief subcommand/)
  assert.match(synthetics[0].text, /chief-close/)
})
