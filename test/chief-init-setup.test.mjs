// Regression: /chief-init must register even when agent setup would throw,
// and the real command path must forward delivery so synthetic replies are visible.
// Re-init modes (skip / merge / overwrite) are exercised through the same execute path.
import assert from "node:assert/strict"
import { access, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { formatInit, INIT_MODE_HELP, parseInitMode } from "../src/init/command.ts"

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
      options: { ...options },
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
  assert.deepEqual(Object.keys(commands).sort(), ["chief", "chief-check", "chief-close", "chief-close-brief", "chief-doctor", "chief-explain", "chief-history", "chief-init", "chief-recover", "chief-resume", "profile"])
  await commands["chief-init"].execute({ sessionID: "chief", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "steer" })
  await access(path.join(home, ".chief"))
  await access(path.join(home, ".opencode", "agents", "chief.md"))
})

test("missing agent.permissions still registers /chief-init", async () => {
  const { commands, agents } = await boot({}, { omitPermissions: true })
  assert.deepEqual(Object.keys(commands).sort(), ["chief", "chief-check", "chief-close", "chief-close-brief", "chief-doctor", "chief-explain", "chief-history", "chief-init", "chief-recover", "chief-resume", "profile"])
  assert.ok(Array.isArray(agents.chief?.permissions))
  assert.ok(agents.chief.permissions.length > 0)
})

test("features.init false still omits the command", async () => {
  const { commands } = await boot({ features: { init: false } })
  assert.deepEqual(Object.keys(commands).sort(), ["profile"])
})

test("chief-init real path forwards delivery to session.synthetic", async () => {
  const { commands, synthetics } = await boot({})
  assert.ok(commands["chief-init"], "chief-init must be registered")
  await commands["chief-init"].execute({
    sessionID: "ses_chief",
    prompt: { text: "--no-ask --permissions keep --scope local" },
    delivery: "steer",
  })
  assert.ok(synthetics.length > 1)
  assert.equal(synthetics[0].sessionID, "ses_chief")
  assert.equal(synthetics[0].delivery, "steer")
  assert.equal(synthetics[0].resume, false)
  assert.match(synthetics[0].text, /Starting \/chief-init/)
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.equal(synthetics.at(-1).resume, undefined)
  assert.match(synthetics.at(-1).text, /Chief of staff home initialised/)
  assert.match(synthetics.at(-1).text, /Created:/)
})

test("chief-init re-run reports already initialised and how to choose a mode", async () => {
  const { home, commands, synthetics } = await boot({})
  await commands["chief-init"].execute({ sessionID: "ses_a", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "queue" })
  await access(path.join(home, ".chief"))
  await commands["chief-init"].execute({ sessionID: "ses_a", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "queue" })
  const rerun = synthetics.slice(synthetics.findIndex((item, index) => index > 0 && item.text === "Starting /chief-init."))
  assert.equal(rerun[0].text, "Starting /chief-init.")
  assert.equal(rerun.at(-1).delivery, "queue")
  assert.match(rerun.at(-1).text, /already initialised/i)
  assert.match(rerun.at(-1).text, /mode skip/)
  assert.match(rerun.at(-1).text, /Created: \(nothing new\)/)
  assert.match(rerun.at(-1).text, /Already present:/)
  assert.match(rerun.at(-1).text, /\/chief-init merge/)
  assert.match(rerun.at(-1).text, /\/chief-init overwrite/)
  assert.match(rerun.at(-1).text, /Re-run modes/)
})

test("formatInit says profile routing is the default", () => {
  const text = formatInit({
    created: ["wiki/index.md"],
    updated: [],
    skipped: [],
    backedUp: [],
    notes: [],
  })
  assert.match(text, /Profile routing is the default/)
  assert.doesNotMatch(text, /models\.routing to "tiers"/)
  assert.match(text, /github-copilot\/tier-strong/)
})

test("formatInit headline marks a full skip as already initialised", () => {
  const text = formatInit({
    created: [],
    skipped: [".chief/", "wiki/"],
    updated: [],
    backedUp: [],
    notes: [],
    stateDir: ".chief",
    mode: "skip",
    modeGuidance: true,
  })
  assert.match(text, /already initialised/i)
  assert.match(text, /Created: \(nothing new\)/)
  assert.match(text, /Already present: \.chief\/, wiki\//)
  assert.match(text, /Re-run modes/)
  assert.ok(text.includes(INIT_MODE_HELP.split("\n")[0]))
})

test("parseInitMode reads skip, merge, overwrite and rejects unknowns", () => {
  assert.deepEqual(parseInitMode(""), {})
  assert.deepEqual(parseInitMode("merge"), { mode: "merge" })
  assert.deepEqual(parseInitMode("--mode=overwrite"), { mode: "overwrite" })
  assert.equal(parseInitMode("explode").mode, undefined)
  assert.match(parseInitMode("explode").error ?? "", /Unknown \/chief-init mode/)
})

test("chief-init merge adds missing agent frontmatter and AGENTS lines without clobbering edits", async () => {
  const { home, commands, synthetics } = await boot({})
  await commands["chief-init"].execute({ sessionID: "ses_m", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "steer" })
  const chiefPath = path.join(home, ".opencode", "agents", "chief.md")
  const customBody = "Custom chief standing orders — keep me.\n"
  await writeFile(
    chiefPath,
    ["---", "mode: primary", "---", customBody].join("\n"),
  )
  const agentsPath = path.join(home, "AGENTS.md")
  const agents = await readFile(agentsPath, "utf8")
  const trimmed = agents
    .split(/\r?\n/)
    .filter((line) => !line.includes("`repos/` —"))
    .join("\n")
  await writeFile(agentsPath, trimmed.endsWith("\n") ? trimmed : `${trimmed}\n`)
  const wikiBefore = await readFile(path.join(home, "wiki", "index.md"), "utf8")

  await commands["chief-init"].execute({ sessionID: "ses_m", prompt: { text: "merge" }, delivery: "steer" })
  assert.equal(synthetics.at(-1)?.delivery, "steer")
  assert.match(synthetics.at(-1)?.text ?? "", /mode merge/)
  const mergedChief = await readFile(chiefPath, "utf8")
  assert.match(mergedChief, /^description:/m)
  assert.match(mergedChief, /Custom chief standing orders — keep me/)
  assert.doesNotMatch(mergedChief, /Custom chief standing orders[\s\S]*description:/)
  assert.match(await readFile(agentsPath, "utf8"), /`repos\/` —/)
  assert.equal(await readFile(path.join(home, "wiki", "index.md"), "utf8"), wikiBefore)
})

test("chief-init overwrite replaces agent files after .bak and never touches wiki or areas", async () => {
  const { home, commands, synthetics } = await boot({})
  await commands["chief-init"].execute({ sessionID: "ses_o", prompt: { text: "--no-ask --permissions keep --scope local" }, delivery: "queue" })
  const chiefPath = path.join(home, ".opencode", "agents", "chief.md")
  const custom = "---\nmode: primary\n---\n\nStale custom chief.\n"
  await writeFile(chiefPath, custom)
  const wikiPath = path.join(home, "wiki", "index.md")
  const wikiCustom = "# Wiki\n\nUser wiki note — do not clobber.\n"
  await writeFile(wikiPath, wikiCustom)
  const areaPath = path.join(home, "areas", "billing.md")
  const areaCustom = "---\nrepos: []\n---\n\n# Billing\n\nUser area note.\n"
  await writeFile(areaPath, areaCustom)
  const briefPath = path.join(home, ".chief", "sessions", "_unbound", "briefs", "my-task.md")
  await mkdir(path.dirname(briefPath), { recursive: true })
  await writeFile(briefPath, "# my-task\n\nUser brief.\n")
  const templatePath = path.join(home, ".chief", "sessions", "_legacy-brief.md")
  await mkdir(path.dirname(templatePath), { recursive: true })
  await writeFile(templatePath, "# old template\n")

  await commands["chief-init"].execute({ sessionID: "ses_o", prompt: { text: "overwrite" }, delivery: "queue" })
  const reply = synthetics.at(-1)
  assert.equal(reply?.delivery, "queue")
  assert.match(reply?.text ?? "", /mode overwrite/)
  assert.match(reply?.text ?? "", /Backed up:/)
  assert.match(reply?.text ?? "", /Updated:/)
  assert.equal(await readFile(`${chiefPath}.bak`, "utf8"), custom)
  assert.match(await readFile(chiefPath, "utf8"), /mode: primary/)
  assert.doesNotMatch(await readFile(chiefPath, "utf8"), /Stale custom chief/)
  assert.equal(await readFile(wikiPath, "utf8"), wikiCustom)
  assert.equal(await readFile(areaPath, "utf8"), areaCustom)
  assert.equal(await readFile(briefPath, "utf8"), "# my-task\n\nUser brief.\n")
  assert.equal(await readFile(`${templatePath}.bak`, "utf8"), "# old template\n")
  assert.match(await readFile(templatePath, "utf8"), /^Done when:/m)
})

test("chief-init unknown mode reports clearly with delivery forwarded", async () => {
  const { commands, synthetics } = await boot({})
  await commands["chief-init"].execute({ sessionID: "ses_bad", prompt: { text: "explode" }, delivery: "steer" })
  assert.equal(synthetics[0].text, "Starting /chief-init.")
  assert.equal(synthetics.at(-1).delivery, "steer")
  assert.match(synthetics.at(-1).text, /Unknown \/chief-init mode "explode"/)
  assert.match(synthetics.at(-1).text, /Re-run modes/)
})
