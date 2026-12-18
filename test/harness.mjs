// A stub host for the plugin: no OpenCode server and no model.
// Needs Node 22.18 or later (it imports the TypeScript source directly).
import { execFileSync } from "node:child_process"
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { after } from "node:test"
import { taskFolder } from "../src/store/layout.ts"

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@opencode/plugin")
      return { url: new URL("./stub-sdk.mjs", import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})
const { default: plugin, ensureHome, formatInit, registeredToolNames } = await import("../src/index.ts")
const { resolveConfig } = await import("../src/config/resolve.ts")
const { FLAT_TO_GROUPED } = await import("../src/config/schema.ts")
const { openStore } = await import("../src/store/paths.ts")
const { stateDirOf } = await import("../src/config/resolve.ts")
const { loadTask, deleteTaskRows } = await import("../src/store/tasks.ts")
const { upsertTask, DEFAULT_SESSION } = await import("./folder-fixture.mjs")
const { loadWorktree, removeWorktree } = await import("../src/store/worktrees.ts")
const { ensureSessionDoc } = await import("../src/store/session-tools.ts")
const { findSessionDoc, saveSessionDoc } = await import("../src/store/session-codec.ts")

export async function independentStores() {
  const { home } = await emptyHome()
  const reopen = () => openStore(home)
  return { left: reopen(), right: reopen(), reopen }
}

/** Machine state lives in chief.sqlite; ignore it (and WAL sidecars) in filesystem snapshots. */
export function isSqliteStoreFile(name) {
  return name === "chief.sqlite" || name.startsWith("chief.sqlite-")
}

export async function dirSnapshot(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  const rows = await Promise.all(
    entries
      .filter((entry) => !isSqliteStoreFile(entry.name))
      .map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name)
        return [file, entry.isFile() && (await readFile(file))]
      }),
  )
  rows.sort((a, b) => a[0].localeCompare(b[0]))
  return rows
}

// One-shot rendezvous: all participants must arrive before any can proceed.
export function barrier(count = 2) {
  const { promise, resolve } = Promise.withResolvers()
  return () => {
    if (--count === 0) resolve()
    return promise
  }
}

// Local to this handle; e.g. file("tasks") precedes the task directory write.
export function interruptAt(store, ...target) {
  return {
    ...store,
    file(...parts) {
      if (parts.length === target.length && parts.every((part, i) => part === target[i]))
        throw new Error(`Interrupted at ${target.join("/")}`)
      return store.file(...parts)
    },
  }
}

export const PROVIDER = "github-copilot"
export const ALIASES = ["tier-cheap", "tier-wide", "tier-mid", "tier-strong"]
const ROUTING_ONLY = { sessions: false, worktrees: false, agents: false, push: "allow", tasks: false, status: false, init: false, cloneMissing: false, continuation: false }
const homes = []
after(() => Promise.all(homes.map((home) => rm(home, { recursive: true, force: true }))))

export const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()
export { ensureHome, formatInit }

// Clones are found only through area files: one file listing each repo at repos/<name>.
export const areaFile = (names) => `---\nrepos:\n${names.map((name) => `  - name: ${name}\n    path: repos/${name}\n`).join("")}---\n\n# Default\n\nTest repos.\n`

async function emptyHome() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-of-staff-")))
  homes.push(home)
  const put = async (file, content) => {
    await mkdir(path.dirname(path.join(home, file)), { recursive: true })
    await writeFile(path.join(home, file), typeof content === "number" ? "x".repeat(content) : content)
    return path.join(home, file)
  }
  await put("opencode.jsonc", "{}\n")
  return { home, put }
}

// A home repo holding three sub-repos. "small" is 4 files in 2 repos; "large" is above the heavy line, in 2 repos.
// The sub-repos are plain directories with a .git entry: enough for sizing, which only looks for that entry.
async function plainFixture() {
  const { home, put } = await emptyHome()
  for (const repo of ["app", "contract", "third"]) await mkdir(path.join(home, "repos", repo, ".git"), { recursive: true })
  await put("areas/default.md", areaFile(["app", "contract", "third"]))
  const invoice = await put("repos/app/src/billing/invoice.ts", 300)
  const tax = await put("repos/app/src/billing/tax.ts", 300)
  const rounding = await put("repos/app/docs/rounding.md", 200)
  const contract = await put("repos/contract/docs/api-contract.md", 200)
  const third = await put("repos/third/README.md", 100)
  const orders = []
  for (const name of ["discount", "fees", "fx", "payout", "proration", "refund", "totals"])
    orders.push(await put(`repos/app/src/orders/${name}.ts`, 18_000))
  return {
    home, put, invoice, tax, rounding, contract, third, orders,
    small: [invoice, tax, rounding, contract],
    large: [invoice, tax, rounding, contract, ...orders],
  }
}

// A home repo that is a git repository, holding two real sub-repo clones under repos/.
async function gitFixture() {
  const { home, put } = await emptyHome()
  const init = async (dir) => {
    git(dir, "init", "-q", "-b", "main")
    git(dir, "config", "user.email", "test@example.com")
    git(dir, "config", "user.name", "Test")
    // Stub fixtures never sign; a host commit.gpgsign would hang every gitFixture on ssh-keygen.
    git(dir, "config", "commit.gpgsign", "false")
    git(dir, "add", "-A")
    git(dir, "commit", "-q", "-m", "initial")
  }
  await put("areas/default.md", areaFile(["app", "contract"]))
  const invoice = await put("repos/app/src/invoice.ts", 300)
  const tax = await put("repos/app/src/tax.ts", 300)
  const contract = await put("repos/contract/docs/api-contract.md", 200)
  const note = await put("wiki/index.md", 100)
  await put(".gitignore", "repos/\nworktrees/\nremotes/\n")
  const publish = async (dir, name) => {
    const bare = path.join(home, "remotes", `${name}.git`)
    await mkdir(path.dirname(bare), { recursive: true })
    git(home, "init", "--bare", "-q", "-b", "main", bare)
    git(dir, "remote", "add", "origin", bare)
    git(dir, "push", "-q", "-u", "origin", "HEAD:main")
    git(dir, "remote", "set-head", "origin", "main")
  }
  const appDir = path.join(home, "repos/app")
  const contractDir = path.join(home, "repos/contract")
  await init(appDir)
  await publish(appDir, "app")
  await init(contractDir)
  await publish(contractDir, "contract")
  await init(home)
  return { home, put, invoice, tax, contract, note, app: path.join(home, "repos/app") }
}

// Tests spell options by their internal flat names; the plugin only accepts the groups.
export function grouped(options = {}) {
  const out = {}
  const flat = []
  for (const [key, value] of Object.entries(options)) {
    const isGroup = value && typeof value === "object" && !Array.isArray(value) && Object.values(FLAT_TO_GROUPED).some((path) => path.startsWith(`${key}.`))
    if (isGroup || !FLAT_TO_GROUPED[key]) out[key] = value
    else flat.push([key, value])
  }
  for (const [key, value] of flat) {
    const [group, nested] = FLAT_TO_GROUPED[key].split(".")
    out[group] = { [nested]: value, ...(out[group] ?? {}) }
  }
  return out
}

// Tests default to the light workflow. A test that asks for features.grill or features.spec gets the full one.
function isolateWorkflow(options) {
  const given = options.features && typeof options.features === "object" ? options.features : {}
  const { grill, spec, ...features } = given
  if (!("workflow" in features)) features.workflow = grill || spec ? "full" : "light"
  const close = { ...(options.close && typeof options.close === "object" ? options.close : {}) }
  if (!("retro" in close) && !("closeRetro" in options)) close.retro = false
  return { ...options, features, close }
}

// Loads one instance of the plugin at a directory. `world` is what instances of one server share.
async function boot(directory, options, world) {
  const tools = {}
  const hooks = {}
  const agents = {}
  const commands = {}
  const messages = []
  const order = []
  const context = {
    location: { directory },
    options,
    model: {
      list: async () => ({
        data: world.models.map((id) => {
          const meta = world.modelMeta?.[id] ?? {}
          return {
            providerID: PROVIDER,
            id,
            modelID: meta.modelID ?? id,
            variants: id === "tier-strong" ? [{ id: "high" }] : [],
          }
        }),
      }),
    },
    agent: {
      list: async () => ({
        data: (world.listedAgents ?? []).map((agent) =>
          typeof agent === "string"
            ? { id: agent, mode: "subagent", hidden: false, description: `${agent} agent` }
            : { mode: "subagent", hidden: false, ...agent },
        ),
      }),
      transform: async (edit) =>
        edit({
          update: (id, change) => {
            agents[id] ??= { id, mode: "all", permissions: [{ action: "*", resource: "*", effect: "allow" }] }
            change(agents[id])
          },
          default: (id) => {
            world.defaultAgent = id
          },
        }),
    },
    tool: {
      transform: async (edit) => edit({ add: (tool) => (tools[tool.name] = tool) }),
      hook: async (name, cb) => {
        const prev = hooks[name]
        hooks[name] = prev
          ? async (event) => {
              await prev(event)
              await cb(event)
            }
          : cb
      },
    },
    command: {
      transform: async (edit) => edit({ add: (command) => (commands[command.name] = command) }),
    },
    permission: {
      assert: async (input) => {
        world.asks.push(input)
        if (world.askDenied) throw new Error("Permission denied by user")
      },
      ...(world.omitPermissionHook
        ? {}
        : {
            hook: async (name, cb) => {
              if (world.permissionHookFails) throw new Error("permission hook refused")
              const key = `permission.${name}`
              const prev = hooks[key]
              hooks[key] = prev
                ? async (event) => {
                    await prev(event)
                    await cb(event)
                  }
                : cb
            },
          }),
    },
    session: {
      hook: async (name, cb) => {
        if (world.liveHookFails && (name === "experimental.model.resolve" || name === "model.request"))
          throw new Error("live capture hook refused")
        const prev = hooks[name]
        hooks[name] = prev
          ? async (event) => {
              await prev(event)
              await cb(event)
            }
          : cb
      },
      move: async ({ sessionID, directory: to }) => {
        if (world.moveFails) throw new Error("move refused")
        world.sessions[sessionID] = to
      },
      get: async ({ sessionID }) => {
        const cost = world.sessionCosts?.[sessionID]
        const model = world.sessionModels?.[sessionID]
        return {
          location: { directory: world.stickToHome ? directory : (world.sessions[sessionID] ?? directory) },
          ...(cost ? { cost: cost.cost, tokens: cost.tokens } : {}),
          ...(model ? { model } : {}),
        }
      },
      context: async ({ sessionID }) => world.sessionMessages?.[sessionID] ?? [],
      ...(world.omitSessionUpdate
        ? {}
        : {
            update: async (input) => {
              if (world.updateFails) throw new Error("session update refused")
              world.updates.push(input)
            },
          }),
      synthetic: async ({ sessionID, text, resume, delivery }) => {
        messages.push({ sessionID, text, resume, delivery })
      },
      form: {
        create: async (input) => {
          const id = "chief-form"
          const defaults = Object.fromEntries((input.fields ?? []).map((field) => [field.key, field.default ?? ""]))
          const answer = world.formAnswer ?? defaults
          world.lastForm = {
            id,
            sessionID: input.sessionID,
            title: input.title,
            fields: input.fields,
            state: world.formCancel ? { status: "cancelled" } : { status: "answered", answer },
          }
          return { id, sessionID: input.sessionID, title: input.title, fields: input.fields }
        },
        get: async () => {
          if (!world.lastForm) throw new Error("No form")
          return world.lastForm
        },
      },
    },
  }
  for (const api of ["command", "agent", "permission", "tool", "session"]) {
    for (const method of ["transform", "hook"]) {
      const register = context[api][method]
      if (register) context[api][method] = (...args) => {
        order.push(`${api}.${method === "hook" ? args[0] : method}`)
        return register(...args)
      }
    }
  }
  await plugin.setup(context)
  return { tools, hooks, agents, commands, messages, directory, order }
}

async function host(fx, options, models) {
  const world = {
    models,
    sessions: {},
    // Optional mock host session spend: { [sessionID]: { cost, tokens } }.
    sessionCosts: options?.sessionCosts ?? {},
    // Optional Session.Info.model per child session id.
    sessionModels: options?.sessionModels ?? {},
    // Optional session.context messages per child session id.
    sessionMessages: options?.sessionMessages ?? {},
    // Optional Model.Info.modelID overrides keyed by picker id (alias → underlying).
    modelMeta: options?.modelMeta ?? {},
    moveFails: false,
    stickToHome: false,
    asks: [],
    askDenied: false,
    updates: [],
    updateFails: false,
    omitSessionUpdate: false,
    omitPermissionHook: false,
    permissionHookFails: false,
    liveHookFails: options?.liveHookFails === true,
    defaultAgent: undefined,
    formAnswer: undefined,
    formCancel: false,
    lastForm: undefined,
    listedAgents: options?.listedAgents,
  }
  const {
    listedAgents: _listedAgents,
    sessionCosts: _sessionCosts,
    sessionModels: _sessionModels,
    sessionMessages: _sessionMessages,
    modelMeta: _modelMeta,
    liveHookFails: _liveHookFails,
    useDefaultWorkflow: _useDefaultWorkflow,
    ...pluginOptions
  } = options ?? {}
  // Tests use the product default, profile routing.
  const routedBase = grouped(pluginOptions)
  // Existing tests open a session task without a grill mark and review with [review].
  // Pin the optional workflow flags off unless the test sets one, or asks for the
  // product defaults with useDefaultWorkflow.
  const routed = options?.useDefaultWorkflow === true ? routedBase : isolateWorkflow(routedBase)
  const stateDir = stateDirOf({ stateDir: routed.paths?.stateDir ?? "" })
  const at = await boot(fx.home, routed, world)
  const call = (name) => async (input) => {
    const tool = at.tools[name]
    if (!tool) throw new Error(`No tool ${name}`)
    return (await tool.execute(input)).content
  }
  const state = (...parts) => path.join(fx.home, stateDir, ...parts)
  const there = (file) => access(file).then(() => true, () => false)
  // Map a former flat path onto the session-folder layout. Tests keep the old relative names;
  // the helper finds the folder from the index, or from sessions/ and archive/ for a doc.
  const located = async (...parts) => {
    const rel = parts.join("/").replace(/\\/g, "/")
    const doc = /^sessions\/([^/]+)\.md$/.exec(rel)
    if (doc && !doc[1].startsWith("_") && !doc[1].endsWith(".spec")) {
      const name = "spec.md"
      const open = state("sessions", doc[1], name)
      const closed = state("archive", doc[1], name)
      if (await there(closed) && !(await there(open))) return closed
      return open
    }
    const spec = /^sessions\/([^/]+)\.spec\.md$/.exec(rel)
    if (spec) {
      const open = state("sessions", spec[1], "spec.md")
      const closed = state("archive", spec[1], "spec.md")
      if (await there(closed) && !(await there(open))) return closed
      return open
    }
    const flat = /^(tasks|reports|worktrees)\/(.+)$/.exec(rel)
    if (flat) {
      const kind = flat[1]
      const name = flat[2]
      const id = kind === "worktrees" ? name.replace(/\.json$/, "") : name.replace(/\.md$/, "").replace(/-(?:standards|spec|pr)$/, "")
      let folder = `sessions/${DEFAULT_SESSION}`
      if (kind !== "worktrees") folder = await taskFolder(openStore(fx.home, stateDir), id)
      const candidate = state(folder, kind, name)
      if (await there(candidate)) return candidate
      for (const root of ["sessions", "archive"]) {
        for (const entry of await readdir(state(root)).catch(() => [])) {
          const found = state(root, entry, kind, name)
          if (await there(found)) return found
        }
      }
      return candidate
    }
    return state(...parts)
  }
  const putLocated = async (rel, content) => {
    const target = await located(rel)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  const putState = (rel, content) => putLocated(rel, content)
  let children = 0
  // A tool call by a session, seen by the instance at the session's current directory.
  const use = async (instance, sessionID, tool, input = {}, agent = "worker") => {
    const event = { tool, sessionID, agent, messageID: "m1", id: "c1", input }
    await instance.hooks["execute.before"](event)
    return event.input
  }
  const self = {
    ...fx, world, at, state, located, stateDir, putState,
    tools: at.tools, toolNames: registeredToolNames(resolveConfig(routed)), agents: at.agents, commands: at.commands, messages: at.messages,
    open: (input) => call("task_open")({ session: "ses_hopen", ...input }),
    // A test that asks only for features.spec gets the full workflow; skip the grill so it can open tasks.
    sessionStart: async (input) => {
      const text = await call("session_start")(input)
      const specOnly = options?.useDefaultWorkflow !== true && options?.features?.spec && !options?.features?.grill
      if (specOnly && /^Created /.test(text)) await call("session_decide")({ session: input?.session, grill: "skipped", reason: "spec-only test" })
      return text
    },
    docResume: (input = {}, ...r) => call("session_start")({ ...input, resume: true }, ...r),
    sessionClose: call("session_close"),
    sessionDecide: call("session_decide"),
    docGrill: ({ status, ...rest }, ...r) => call("session_decide")({ ...rest, grill: status }, ...r),
    specWrite: call("spec_write"),
    ticketDraft: call("ticket_draft"),
    ticketApprove: call("ticket_approve"),
    // What a delegated worker does when it finishes: the claim goes through task_submit, not a report file.
    submit: (sessionID, task, status = "done", extra = {}) => at.tools.task_submit.execute(
      { task, status, summary: "Submitted.", evidence: [], changedFiles: [], issues: [], ...extra }, { sessionID }),
    findings: call("task_findings"),
    verify: call("task_verify"),
    map: call("repo_map"),
    worktree: async (input, ...r) => {
      const store = openStore(fx.home, stateDir)
      if (input?.task && !(await loadTask(store, input.task))) await upsertTask(store, input.task, {})
      return call("task_worktree")(input, ...r)
    }, removeWorktree: (input, ...r) => call("task_close")({ ...input, worktreeOnly: true }, ...r), close: call("task_close"),
    status: call("task_status"), index: call("repo_index"), find: call("area_find"),
    boot: (directory) => boot(directory, routed, world),
    use,
    runCommand: async (name, sessionID = "chief", promptText = "") => {
      const command = at.commands[name]
      if (!command) throw new Error(`No command ${name}`)
      await command.execute({ sessionID, prompt: { text: promptText }, delivery: "steer" })
      return at.messages.at(-1)
    },
    delegate: async (agent, description, extra = {}) => {
      const named = /^\[(?!lookup|map)[^\]]*\]\s+([A-Za-z0-9][\w.-]*)/.exec(description)?.[1]
      const store = openStore(fx.home, stateDir)
      if (named && !(await loadTask(store, named))) await upsertTask(store, named, {})
      return use(at, extra.parent ?? "chief", "subagent", { agent, description, prompt: "P", model: "x/y", sessionID: extra.child })
    },
    // The child session's first prompt reaching the server, as it does when the subagent tool runs.
    start: async (sent) => {
      const sessionID = `child-${++children}`
      await at.hooks.prompt({ sessionID, prompt: { text: `You are a subagent spawned by another session.\n${sent.prompt}` } })
      return sessionID
    },
    idle: (instance, sessionID) => instance.hooks["experimental.idle"]({ sessionID, background: [] }),
    // Runs both review axes to a passing verdict from the instance in the task's worktree.
    reviewBoth: async (instance, task) => {
      for (const axis of ["standards", "spec"]) {
        const child = await self.start(await self.delegate("reviewer", `[review/${axis}] ${task}`))
        await self.submit(child, task)
        await self.idle(instance, child)
      }
    },
    // Binds a task to a session carrying Problem, Solution, Done when and optional AC from the text.
    doc: async (task, text = `# ${task}\nProblem: x\nSolution: x\nDone when: npm test\n`) => {
      const store = openStore(fx.home, stateDir)
      const key = "h-doc"
      const ensured = await ensureSessionDoc(store, "ses_hdoc", { slug: key })
      const line = (name) => new RegExp(`^${name}:\\s*(.*)$`, "im").exec(text)?.[1]?.trim()
      const current = await findSessionDoc(store, key)
      await saveSessionDoc(store, { ...current, problem: line("Problem") ?? current.problem, solution: line("Solution") ?? current.solution })
      const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim()
      await upsertTask(store, task, {
        sessionKey: ensured.session,
        ...(title ? { title } : {}),
        ...(line("Done when") ? { doneWhen: line("Done when") } : {}),
        ...(line("AC") ? { ac: line("AC") } : {}),
      })
    },
    // Task state lives in chief.sqlite. These read and write it the way the tools do.
    getWorktree: (task) => loadWorktree(openStore(fx.home, stateDir), task),
    dropWorktree: (task) => removeWorktree(openStore(fx.home, stateDir), task),
    getTask: (task) => loadTask(openStore(fx.home, stateDir), task),
    setTask: (task, patch) => upsertTask(openStore(fx.home, stateDir), task, patch),
    dropTask: async (task) => {
      deleteTaskRows(openStore(fx.home, stateDir), task)
      await rm(await located("tasks", `${task}.md`), { force: true })
    },
    taskFile: async (task) => {
      const folder = await taskFolder(openStore(fx.home, stateDir), task)
      return readFile(state(folder, "tasks", `${task}.md`), "utf8")
    },
  }
  return self
}

// Routing, sizing and complexity only, on plain directories.
export const routingHost = async (options = {}, models = ALIASES) => host(await plainFixture(), { ...ROUTING_ONLY, ...options }, models)
// Every part on, as installed, on real git repositories.
export const fullHost = async (options = {}) => host(await gitFixture(), options, ALIASES)
