// Headless /chief-init flags write without forms. A form that cannot be shown writes nothing.
import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { parseInitRequest } from "../src/init/permissions-write.ts"
import { exists } from "../src/store/paths.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { default: plugin } = await import("../src/index.ts")

test("headless init flags parse and reject an unknown agent", () => {
  const parsed = parseInitRequest("--no-ask --permissions keep --scope local --agents chief,scout --area keep --profile keep --repos repos --worktree {repo}.wt/{task} --ecosystem strict")
  assert.equal(parsed.error, undefined)
  assert.deepEqual(parsed.agents, ["chief", "scout"])
  assert.equal(parsed.area, "keep")
  assert.equal(parsed.ecosystem, "strict")
  assert.equal(parsed.ask, false)
  assert.match(parseInitRequest("--agents chief,ghost").error ?? "", /Unknown --agents/)
  assert.equal(parseInitRequest("--dry-run --ask").ask, true)
})

async function boot(form) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-flags-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{\n  \"plugins\": [{ \"package\": \"opencode-chief-of-staff\", \"options\": {} }]\n}\n")
  const commands = {}
  const synthetics = []
  const titles = []
  await plugin.setup({
    location: { directory: home },
    options: { models: { routing: "tiers" } },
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
      form: form ?? {
        create: async (input) => {
          titles.push(input.title)
          return { id: "frm" }
        },
        get: async () => ({ state: { status: "answered", answer: { scope: "local", permissions: "keep", confirm: "write" } } }),
      },
    },
  })
  return { home, commands, synthetics, titles }
}

test("explicit headless flags install without a form", async () => {
  const { home, commands, titles } = await boot()
  await commands["chief-init"].execute({
    sessionID: "ses",
    prompt: { text: "--no-ask --permissions keep --scope local --agents chief,scout,worker,reviewer --area keep --profile economy --repos clones" },
    delivery: "steer",
  })
  assert.deepEqual(titles, [])
  assert.equal(await exists(path.join(home, ".opencode/agents/chief.md")), true)
  assert.equal(await exists(path.join(home, ".opencode/agents/pr-creator.md")), false)
  assert.equal(await exists(path.join(home, "areas/billing.md")), false)
  const config = await readFile(path.join(home, "opencode.jsonc"), "utf8")
  assert.match(config, /"profile": "economy"/)
  assert.match(config, /"repos": "clones"/)
  assert.match(config, /"prCreator": false/)
})

test("--dry-run --ask previews through the forms and writes nothing", async () => {
  const { home, commands, synthetics, titles } = await boot()
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "--dry-run --ask" }, delivery: "steer" })
  assert.deepEqual(titles, ["Confirm the detected project", "Where and what to install"])
  assert.match(synthetics.at(-1).text, /Dry run/)
  assert.match(synthetics.at(-1).text, /Would create/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), false)
})

test("a wizard form that cannot be shown writes nothing and names the safe flag line", async () => {
  const { home, commands, synthetics } = await boot({
    create: async () => {
      throw new Error("forms unavailable")
    },
    get: async () => ({ state: { status: "pending" } }),
  })
  await commands["chief-init"].execute({ sessionID: "ses", prompt: { text: "" }, delivery: "steer" })
  assert.match(synthetics.at(-1).text, /forms unavailable/)
  assert.match(synthetics.at(-1).text, /Nothing was written/)
  assert.match(synthetics.at(-1).text, /\/chief-init --no-ask --permissions keep --scope local/)
  assert.equal(await exists(path.join(home, "wiki/index.md")), false)
})
