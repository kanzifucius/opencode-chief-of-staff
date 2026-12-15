// Regression: OpenCode hides a synthetic timeline message that has no description, and the notice row
// shows that description rather than the message text. /chief-init already writes the home, but the
// command reply must carry a description so the TUI shows what was detected, written, skipped, or failed.
// The same command path must load init templates from the packed package layout.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { access, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { CLOSE_BRIEF_NO_OPEN_MESSAGE } from "../src/store/sessions.ts"
import { CLOSE_NO_OPEN_TASKS_MESSAGE } from "../src/tools/close.ts"

const exec = promisify(execFile)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})

async function packedRoot() {
  const dest = await mkdtemp(path.join(tmpdir(), "chief-pack-"))
  const { stdout } = await exec("npm", ["pack", "--pack-destination", dest], { cwd: root })
  const tarball = stdout.trim().split("\n").at(-1)
  assert.ok(tarball, "npm pack printed a tarball name")
  await exec("tar", ["-xzf", path.join(dest, tarball), "-C", dest])
  return path.join(dest, "package")
}

async function boot(pluginFile, hooks = {}) {
  const { default: plugin } = await import(pathToFileURL(pluginFile).href)
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-notice-")))
  await writeFile(path.join(home, "opencode.jsonc"), "{}\n")
  const commands = {}
  const synthetics = []
  await plugin.setup({
    location: { directory: home },
    options: {},
    model: { list: async () => ({ data: [] }) },
    agent: {
      list: async () => ({ data: [] }),
      transform: async (edit) =>
        edit({
          update: (id, change) => change({ id, mode: "all", permissions: [] }),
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
        create: async () => ({ id: "frm" }),
        get: hooks.form ?? (async () => ({ state: { status: "answered", answer: { scope: "local", permissions: "keep" } } })),
      },
    },
  })
  return { home, commands, synthetics }
}

function notice(reply) {
  assert.ok(reply, "command posted a synthetic reply")
  assert.equal(typeof reply.description, "string")
  assert.ok(reply.description.trim(), "TUI notice description is empty, so the timeline hides the reply")
  assert.equal(reply.description, reply.text)
  return reply.description
}

test("packed /chief-init writes templates and posts a TUI-visible report", async () => {
  const packed = await packedRoot()
  await access(path.join(packed, "templates", "init", "wiki-index.md"))
  await access(path.join(packed, "templates", "init", "session-brief.md"))
  const { home, commands, synthetics } = await boot(path.join(packed, "src", "index.ts"))
  assert.equal(typeof commands["chief-init"]?.execute, "function")

  await commands["chief-init"].execute({ sessionID: "ses_init", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "steer" })
  const first = synthetics.at(-1)
  assert.equal(first.delivery, "steer")
  const shown = notice(first)
  assert.match(shown, /Chief of staff home initialised/)
  assert.match(shown, /Created:/)
  assert.match(shown, /wiki\/index\.md/)
  assert.match(shown, /Permission proposal:/)
  assert.match(shown, /Tools: npm \*/)
  assert.match(shown, /Keeping the current permission rules/)

  const wiki = await readFile(path.join(home, "wiki", "index.md"), "utf8")
  const wikiTemplate = await readFile(path.join(packed, "templates", "init", "wiki-index.md"), "utf8")
  assert.equal(wiki.trim(), wikiTemplate.trim())
  const brief = await readFile(path.join(home, ".chief", "sessions", "_template.md"), "utf8")
  const briefTemplate = await readFile(path.join(packed, "templates", "init", "session-brief.md"), "utf8")
  assert.equal(brief.trim(), briefTemplate.trim())
  await access(path.join(home, ".opencode", "agents", "chief.md"))
  await access(path.join(home, "AGENTS.md"))

  synthetics.length = 0
  await commands["chief-init"].execute({ sessionID: "ses_init", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "queue" })
  const again = synthetics.at(-1)
  assert.equal(again.delivery, "queue")
  const skipped = notice(again)
  assert.match(skipped, /already initialised/i)
  assert.match(skipped, /Created: \(nothing new\)/)
  assert.match(skipped, /Already present:/)
  assert.match(skipped, /wiki\/index\.md/)

  synthetics.length = 0
  await commands["chief-init"].execute({ sessionID: "ses_init", prompt: { text: "explode" }, delivery: "steer" })
  const failed = notice(synthetics.at(-1))
  assert.match(failed, /Unknown \/chief-init mode/)
})

test("packed /chief-init posts progress before the final report", async () => {
  const packed = await packedRoot()
  const { home, commands, synthetics } = await boot(path.join(packed, "src", "index.ts"))
  await commands["chief-init"].execute({ sessionID: "ses_bare", prompt: { text: "" }, delivery: "steer" })
  const asked = synthetics.map((item) => notice(item))
  assert.match(asked[0], /Starting \/chief-init/)
  assert.match(asked.at(-1), /Do not call the question tool/)
  assert.match(asked.at(-1), /\/chief-init --no-ask --permissions keep --scope local/)
  assert.equal(asked.some((text) => /Asking about permission rules/.test(text)), false)
  assert.equal(await access(path.join(home, "wiki", "index.md")).then(() => true, () => false), false)

  synthetics.length = 0
  await commands["chief-init"].execute({
    sessionID: "ses_progress",
    prompt: { text: "--no-ask --permissions keep --scope local" },
    delivery: "steer",
  })
  const texts = synthetics.map((item) => notice(item))
  assert.match(texts[0], /Starting \/chief-init/)
  assert.ok(texts.some((text) => /Writing the home skeleton/.test(text)))
  assert.ok(texts.some((text) => /Writing agent files/.test(text)))
  assert.equal(texts.some((text) => /Asking about permission rules/.test(text)), false)
  assert.equal(texts.some((text) => /Detecting the project/.test(text)), false)
  assert.match(texts.at(-1), /Chief of staff home initialised/)
  for (const item of synthetics.slice(0, -1)) assert.equal(item.resume, false)
  assert.equal(synthetics.at(-1).resume, undefined)
  assert.equal(synthetics.at(-1).delivery, "steer")
})

test("packed slash commands post a TUI-visible notice", async () => {
  const packed = await packedRoot()
  const { commands, synthetics } = await boot(path.join(packed, "src", "index.ts"))

  synthetics.length = 0
  await commands.profile.execute({ sessionID: "ses_profile", prompt: { text: "" }, delivery: "steer" })
  assert.match(notice(synthetics.at(-1)), /Active profile: balanced/)

  synthetics.length = 0
  await commands["chief-close"].execute({ sessionID: "ses_close", prompt: { text: "" }, delivery: "steer" })
  assert.equal(notice(synthetics.at(-1)), CLOSE_NO_OPEN_TASKS_MESSAGE)

  synthetics.length = 0
  await commands["chief-close-brief"].execute({ sessionID: "ses_brief", prompt: { text: "" }, delivery: "queue" })
  assert.equal(synthetics.at(-1).delivery, "queue")
  assert.equal(notice(synthetics.at(-1)), CLOSE_BRIEF_NO_OPEN_MESSAGE)

  synthetics.length = 0
  await commands.chief.execute({ sessionID: "ses_chief", prompt: { text: "nope" }, delivery: "steer" })
  assert.match(notice(synthetics.at(-1)), /Unknown \/chief subcommand/)
})
