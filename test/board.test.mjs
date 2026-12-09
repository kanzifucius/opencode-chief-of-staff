// The TUI task panel reads state and draws it. It does not route or write briefs.
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { askScope, briefScreen, installFromPrompt, needsDecision, presentBoard, statusStrip, taskRows } from "../src/board.ts"
import { openStore } from "../src/state.ts"
import { resolveConfig } from "../src/config.ts"
import plugin, { TASK_PANEL_KEY } from "../src/tui.ts"

const exists = (p) => readFile(p).then(() => true, () => false)

async function homeWith(task, brief) {
  const home = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const store = openStore(home)
  await mkdir(store.file("tasks"), { recursive: true })
  await mkdir(store.file("briefs"), { recursive: true })
  await writeFile(store.file("tasks", "T-1.md"), task)
  if (brief !== undefined) await writeFile(store.file("briefs", "T-1.md"), brief)
  return { home, store }
}

test("statusStrip summarises open tasks and decisions", () => {
  assert.equal(statusStrip([]), "Chief: no open tasks")
  assert.equal(
    statusStrip([
      { task: "a", title: "Auth", status: "needs-decision" },
      { task: "b", title: "b", status: "running" },
      { task: "c", title: "Docs", status: "done" },
    ]),
    "Chief: 2 open · decide 1 (Auth) · active 1",
  )
  assert.equal(needsDecision([{ status: "running" }]), false)
  assert.equal(needsDecision([{ status: "needs-decision" }]), true)
})

test("a missing Goal, Scope or Done when line is named on the brief screen", () => {
  const text = briefScreen("T-1", "# T-1\nScope: billing\n")
  assert.match(text, /Missing: Goal/)
  assert.match(text, /Missing: Done when/)
  assert.doesNotMatch(text, /Missing: Scope/)
  assert.match(briefScreen("T-1", "Goal: a\nScope: b\nDone when: npm test\n"), /are present/)
  assert.match(briefScreen("T-1", "Goal: a\nScope: b\nDone when: true\n"), /runnable check/)
  assert.match(briefScreen("T-1", undefined), /Missing: Goal[\s\S]*\(no brief\)/)
})

test("the task list shows status, worktree, branch and ahead, and does not write", async () => {
  const task = [
    "---",
    "status: running",
    "title: Fix rounding",
    "worktree: repos/app.wt/T-1",
    "branch: task/T-1",
    "base: origin/main",
    "---",
    "",
    "# Fix rounding",
    "",
  ].join("\n")
  const { store } = await homeWith(task, "# T-1 Fix rounding\nScope: billing\n")
  const before = await readFile(store.file("tasks", "T-1.md"), "utf8")
  const rows = await taskRows(store)
  assert.equal(rows[0].status, "running")
  assert.equal(rows[0].title, "Fix rounding")
  assert.equal(rows[0].worktree, "repos/app.wt/T-1")
  assert.equal(rows[0].branch, "task/T-1")
  assert.equal(rows[0].ahead, "-")
  assert.equal(rows[0].base, "origin/main")
  const alerts = []
  let selects = 0
  await presentBoard({
    async select(options) {
      selects += 1
      assert.equal(options.options[0].title, "T-1 — Fix rounding  running")
      assert.match(options.options[0].description, /repos\/app\.wt\/T-1\s+task\/T-1\s+ahead=- of origin\/main/)
      assert.equal(options.actions[0].bind, "i")
      return selects === 1 ? "T-1" : undefined
    },
    async alert(options) {
      alerts.push(options)
    },
  }, store, async () => {})
  assert.equal(alerts[0].title, "T-1 — Fix rounding")
  assert.match(alerts[0].message, /Missing: Goal/)
  assert.match(alerts[0].message, /Missing: Done when/)
  assert.equal(await readFile(store.file("tasks", "T-1.md"), "utf8"), before)
  assert.equal(await exists(store.file("routing.jsonl")), false)
  assert.equal(await exists(store.file("context", "T-1.md")), false)
})

test("an empty task list says so and writes nothing", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const store = openStore(home)
  const alerts = []
  await presentBoard({
    async select() {
      throw new Error("select should not run")
    },
    async alert(options) {
      alerts.push(options)
    },
  }, store, async () => {})
  assert.match(alerts[0].message, /No tasks/)
  assert.equal(await exists(store.file("tasks")), false)
})

test("the TUI prompt keeps local unless global is chosen", async () => {
  assert.equal(await askScope({
    async select() {
      return undefined
    },
    async alert() {},
  }), "cancel")
  assert.equal(await askScope({
    async select(options) {
      assert.equal(options.title, "Install chief of staff locally or globally?")
      assert.equal(options.current, "local")
      return "local"
    },
    async alert() {},
  }), "local")
  assert.equal(await askScope({
    async select() {
      return "yes"
    },
    async alert() {},
  }), "local")
})

test("the TUI install prompt writes local agent files and does not write a routing log", async () => {
  const here = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const result = await installFromPrompt(here, resolveConfig(undefined), {
    async select() {
      return "local"
    },
    async alert() {},
  })
  assert.match(result.notes.join("\n"), /Installed locally/)
  assert.match(result.notes.join("\n"), /start a new session to use chief/)
  assert.match(await readFile(path.join(here, ".opencode/agents/chief.md"), "utf8"), /mode: primary/)
  for (const name of ["scout", "worker", "reviewer"])
    assert.equal(await exists(path.join(here, ".opencode/agents", `${name}.md`)), true)
  assert.equal(await exists(path.join(here, ".chief/routing.jsonl")), false)
  assert.match(await readFile(path.join(here, "opencode.jsonc"), "utf8"), /"default_agent": "chief"/)
})

test("ctrl+shift+b opens the task panel and init is not a second slash command", () => {
  const commands = []
  plugin.setup({
    location: undefined,
    options: {},
    keymap: {
      layer(factory) {
        commands.push(...factory().commands)
      },
    },
    ui: {
      dialog: {},
      toast: { show() {} },
    },
    attention: { notify: async () => ({ ok: true }) },
  })
  const board = commands.find((command) => command.id === "chief.board")
  const status = commands.find((command) => command.id === "chief.status")
  const init = commands.find((command) => command.id === "chief.init")
  assert.equal(board.bind, TASK_PANEL_KEY)
  assert.equal(TASK_PANEL_KEY, "ctrl+shift+b")
  assert.equal(board.slash, undefined)
  assert.equal(status.slash, undefined)
  assert.match(status.description, /needs-decision/)
  assert.equal(init.slash, undefined)
  assert.match(init.description, /\/chief-init/)
})
