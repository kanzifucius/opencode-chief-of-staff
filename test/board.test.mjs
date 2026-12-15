// The TUI task panel reads state and draws it. It does not route or write briefs.
import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import {
  briefScreen,
  cardFlags,
  cardLines,
  columnHeading,
  columnWindowCount,
  dialogSizeFor,
  filterRowsBySession,
  groupColumns,
  initialCursor,
  moveCard,
  moveColumn,
  needsDecision,
  presentBoard,
  selectedRow,
  statusStrip,
  taskRows,
  taskSliceScreen,
  visibleColumns,
} from "../src/tui/board.ts"
import { askScope, installFromPrompt } from "../src/tui/init-prompt.ts"
import { openStore } from "../src/store/paths.ts"
import { resolveConfig } from "../src/config/resolve.ts"
import plugin, { TASK_PANEL_KEY } from "../src/tui.ts"

const exists = (p) => readFile(p).then(() => true, () => false)

async function homeWith(task, brief) {
  const home = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const store = openStore(home)
  await mkdir(store.file("sessions", "_unbound", "tasks"), { recursive: true })
  await mkdir(store.file("sessions", "_unbound", "briefs"), { recursive: true })
  await mkdir(store.file("index"), { recursive: true })
  await writeFile(store.file("index", "T-1"), "sessions/_unbound\n")
  await writeFile(store.file("sessions", "_unbound", "tasks", "T-1.md"), task)
  if (brief !== undefined) await writeFile(store.file("sessions", "_unbound", "briefs", "T-1.md"), brief)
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
  assert.equal(
    statusStrip([
      { task: "a", title: "Auth", status: "needs-decision", agent: "pr" },
      { task: "b", title: "b", status: "running", agent: "senior-worker" },
    ]),
    "Chief: 2 open · decide 1 (Auth · pr) · active 1 via senior-worker",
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
  assert.match(briefScreen("T-1", "Goal: a\nScope: b\nDone when: true\n"), /accepted form: Done when: `npm test`/)
  assert.match(briefScreen("T-1", undefined), /Missing: Goal[\s\S]*\(no brief\)/)
})

test("taskSliceScreen links the session brief title and filterRowsBySession filters", () => {
  const slice = taskSliceScreen({
    task: "t-1",
    text: "Goal: g\nScope: s\nDone when: `npm test`\n",
    source: "session",
    sessionTitle: "Invoice sprint",
    sessionPath: ".chief/sessions/ses_1.md",
    ac: "WHEN x, SHALL y.",
  })
  assert.match(slice, /Session brief: Invoice sprint/)
  assert.match(slice, /AC: WHEN x, SHALL y\./)
  assert.match(slice, /are present/)
  const rows = [
    { task: "a", title: "A", status: "queued", worktree: "-", branch: "-", ahead: "0", base: "main", briefSession: "ses_1" },
    { task: "b", title: "B", status: "queued", worktree: "-", branch: "-", ahead: "0", base: "main", briefSession: "ses_2" },
    { task: "c", title: "C", status: "queued", worktree: "-", branch: "-", ahead: "0", base: "main" },
  ]
  assert.deepEqual(filterRowsBySession(rows, "ses_1").map((row) => row.task), ["a"])
  const resumed = [
    ...rows,
    {
      task: "d",
      title: "D",
      status: "queued",
      worktree: "-",
      branch: "-",
      ahead: "0",
      base: "main",
      briefSession: "ope-sprint-14",
    },
  ]
  assert.deepEqual(
    filterRowsBySession(resumed, "ses_new", new Set(["ope-sprint-14", "ses_new"])).map((row) => row.task),
    ["d"],
  )
  assert.deepEqual(filterRowsBySession(rows, undefined).map((row) => row.task), ["a", "b", "c"])
})

test("worktree-only orphans do not appear as queued board cards", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-board-orphan-"))
  const store = openStore(home)
  await mkdir(store.file("sessions", "_unbound", "worktrees"), { recursive: true })
  await writeFile(
    store.file("sessions", "_unbound", "worktrees", "ghost-scout.json"),
    JSON.stringify({
      task: "ghost-scout",
      path: path.join(home, "trees", "ghost"),
      branch: "cos/ghost",
      repo: "demo",
      base: "main",
      created: true,
    }) + "\n",
  )
  assert.deepEqual(await taskRows(store), [])
})

test("the task list shows status, worktree, branch and ahead, and does not write", async () => {
  const task = [
    "---",
    "status: running",
    "title: Fix rounding",
    "worktree: repos/app.wt/T-1",
    "branch: task/T-1",
    "base: origin/main",
    'size: {"load":"light","files":1,"repos":1,"bytes":10,"tokens":3,"paths":[],"task":"T-1","at":"2026-01-01T00:00:00.000Z"}',
    'complexity: {"level":"low","files":1,"dirs":1,"cause_known":true,"design_choice":false,"paths":[],"task":"T-1","at":"2026-01-01T00:00:00.000Z"}',
    "stakes: low",
    "agent: senior-worker",
    "review: finished",
    "findings: pending",
    "---",
    "",
    "# Fix rounding",
    "",
  ].join("\n")
  const { store } = await homeWith(task, "# T-1 Fix rounding\nScope: billing\n")
  const before = await readFile(store.file("sessions", "_unbound", "tasks", "T-1.md"), "utf8")
  const rows = await taskRows(store)
  assert.equal(rows[0].status, "running")
  assert.equal(rows[0].title, "Fix rounding")
  assert.equal(rows[0].worktree, "repos/app.wt/T-1")
  assert.equal(rows[0].branch, "task/T-1")
  assert.equal(rows[0].ahead, "-")
  assert.equal(rows[0].base, "origin/main")
  assert.equal(rows[0].agent, "senior-worker")
  assert.equal(rows[0].load, "light")
  assert.equal(rows[0].complexity, "low")
  assert.equal(rows[0].stakes, "low")
  assert.equal(rows[0].review, "finished")
  assert.equal(rows[0].findings, "pending")
  assert.match(cardLines(rows[0]).join("\n"), /^T-1 Fix rounding\nsenior-worker\n/)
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
  assert.equal(await readFile(store.file("sessions", "_unbound", "tasks", "T-1.md"), "utf8"), before)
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
  assert.equal(await exists(store.file("sessions", "_unbound", "tasks")), false)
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

function installDialog(overrides = {}) {
  const alerts = []
  const dialog = {
    alerts,
    async select(options) {
      if (overrides.select) return overrides.select(options)
      return options.current
    },
    async alert(options) {
      alerts.push(options)
    },
    async confirm(options) {
      if (overrides.confirmWrite === false && options.title === "Write this install?") return false
      if (overrides.keepCreator === false && options.title === "Write pr-creator?") return false
      if (options.title === "Show permission rules?") return overrides.showRules ?? false
      return overrides.confirm ?? true
    },
    async prompt(options) {
      return options.value ?? ""
    },
  }
  return dialog
}

test("the TUI install prompt writes local agent files and does not write a routing log", async () => {
  const here = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const dialog = installDialog()
  const result = await installFromPrompt(here, resolveConfig(undefined), dialog)
  assert.ok(dialog.alerts.some((item) => /Would create|Plan for mode/.test(item.message)))
  assert.match(result.notes.join("\n"), /Installed locally/)
  assert.match(result.notes.join("\n"), /start a new session to use chief/)
  assert.match(await readFile(path.join(here, ".opencode/agents/chief.md"), "utf8"), /mode: primary/)
  for (const name of ["scout", "worker", "reviewer"])
    assert.equal(await exists(path.join(here, ".opencode/agents", `${name}.md`)), true)
  assert.equal(await exists(path.join(here, ".chief/routing.jsonl")), false)
  assert.match(await readFile(path.join(here, "opencode.jsonc"), "utf8"), /"default_agent": "chief"/)
})

test("the TUI install prompt writes nothing when confirm is declined", async () => {
  const here = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const result = await installFromPrompt(here, resolveConfig(undefined), installDialog({ confirmWrite: false }))
  assert.match(result.notes.join("\n"), /Nothing was written/)
  assert.equal(await exists(path.join(here, "wiki/index.md")), false)
  assert.equal(await exists(path.join(here, ".opencode/agents/chief.md")), false)
})

test("the TUI install prompt writes nothing when a choice is cancelled", async () => {
  const here = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const result = await installFromPrompt(here, resolveConfig(undefined), installDialog({
    async select() {
      return undefined
    },
  }))
  assert.match(result.notes.join("\n"), /Nothing was written/)
  assert.equal(await exists(path.join(here, ".chief")), false)
  assert.equal(await exists(path.join(here, "wiki/index.md")), false)
})

test("the TUI install prompt can leave pr-creator unwritten", async () => {
  const here = await mkdtemp(path.join(tmpdir(), "chief-board-"))
  const result = await installFromPrompt(here, resolveConfig(undefined), installDialog({ keepCreator: false }))
  assert.match(result.notes.join("\n"), /Installed locally/)
  assert.equal(await exists(path.join(here, ".opencode/agents/chief.md")), true)
  assert.equal(await exists(path.join(here, ".opencode/agents/pr-creator.md")), false)
})

test("ctrl+shift+b and /chief-board open the task panel; init stays palette-only in the TUI", () => {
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
  assert.deepEqual(board.slash, { name: "chief-board", aliases: ["chief-tasks", "board"] })
  assert.match(board.description, /\/chief-board/)
  assert.equal(status.slash, undefined)
  assert.match(status.description, /needs-decision/)
  assert.match(board.description, /Kanban board/)
  assert.equal(init.slash, undefined)
  assert.match(init.description, /\/chief-init/)
})


test("kanban columns group by status and window on narrow widths", () => {
  const rows = [
    { task: "T-1", title: "Auth", status: "running", worktree: "-", branch: "feat/auth", ahead: "3", base: "main", agent: "worker", load: "heavy", complexity: "high", stakes: "high", review: "finished" },
    { task: "T-2", title: "Docs", status: "done", worktree: "-", branch: "docs", ahead: "0", base: "main", load: "light", complexity: "low", stakes: "low" },
    { task: "T-3", title: "Fix", status: "queued", worktree: "-", branch: "feat/t3", ahead: "0", base: "main", load: "light", complexity: "low", stakes: "low" },
    { task: "T-4", title: "Pay", status: "needs-decision", worktree: "-", branch: "feat/pay", ahead: "1", base: "main", agent: "pr", load: "heavy", complexity: "high", stakes: "high", findings: "pending" },
  ]
  const columns = groupColumns(rows)
  assert.equal(columns.map((column) => column.id).join(","), "queued,running,blocked,decide,review,done")
  assert.equal(columnHeading(columns[0]), "Queued(1)")
  assert.equal(columnHeading(columns[2]), "Blocked")
  assert.equal(columnWindowCount(116), 6)
  assert.equal(columnWindowCount(90), 3)
  assert.equal(columnWindowCount(60), 2)
  assert.equal(dialogSizeFor(116), "xlarge")
  assert.equal(dialogSizeFor(90), "large")
  assert.equal(dialogSizeFor(60), "medium")
  let cursor = initialCursor(columns, 60)
  assert.equal(columns[cursor.column].id, "decide")
  cursor = moveColumn(columns, cursor, 60, -1)
  assert.equal(columns[cursor.column].id, "blocked")
  cursor = moveColumn(columns, cursor, 60, -1)
  assert.equal(columns[cursor.column].id, "running")
  const shown = visibleColumns(columns, cursor, 60)
  assert.equal(shown.columns.map((column) => column.id).join(","), "running,blocked")
  cursor = moveCard(columns, cursor, 60, 1)
  assert.equal(selectedRow(columns, cursor)?.task, "T-1")
  assert.equal(cardFlags({ review: "finished", findings: "pending" }), "★R !")
  assert.equal(cardFlags({ prNumber: 12 }), "PR#12")
  assert.equal(cardFlags({ branchPushed: true }), "pushed")
  assert.match(cardLines(rows[0]).join("\n"), /heavy hi/)
  assert.match(cardLines(rows[0]).join("\n"), /^T-1 Auth\nworker\n/)
  assert.match(cardLines(rows[0]).join("\n"), /★R/)
  assert.match(cardLines(rows[3]).join("\n"), /!$/)
  assert.match(cardLines(rows[3]).join("\n"), /^T-4 Pay\npr\n/)
  assert.doesNotMatch(cardLines(rows[2]).join("\n"), /\npr\n|\nworker\n/)
})

test("needsPr flags done tasks with commits and no PR url", async () => {
  const { needsPr } = await import("../src/tui/board.ts")
  assert.equal(needsPr({ status: "done", ahead: "2", prUrl: undefined }), true)
  assert.equal(needsPr({ status: "done", ahead: "2", prUrl: "https://example/pr/1" }), false)
  assert.equal(needsPr({ status: "running", ahead: "2" }), false)
  assert.equal(needsPr({ status: "done", ahead: "0" }), false)
  assert.equal(needsPr({ status: "done", ahead: "1", findings: "pending" }), false)
  assert.equal(needsPr({ status: "done", ahead: "1", verify: "fail" }), false)
})

test("presentBoard uses dialog.show when a board render is supplied", async () => {
  const task = [
    "---",
    "status: queued",
    "title: Ship board",
    "---",
    "",
  ].join("\n")
  const { store } = await homeWith(task, "Goal: a\nScope: b\nDone when: npm test\n")
  const sizes = []
  const alerts = []
  let picks = 0
  await presentBoard(
    {
      show(render, onClose) {
        assert.equal(typeof render, "function")
        // Stub host: resolve the pick without mounting Solid.
        picks += 1
        if (picks === 1) {
          // The real render closes via clear(); here we just settle through onPick path by calling clear after set.
        }
      },
      set(options) {
        sizes.push(options)
      },
      clear() {},
      async select() {
        throw new Error("select should not run when show+renderBoard are present")
      },
      async alert(options) {
        alerts.push(options)
      },
    },
    store,
    async () => {},
    {
      renderBoard: (props) => {
        // Immediately pick then dismiss on the second present loop.
        queueMicrotask(() => {
          if (picks === 1) props.onPick("T-1")
          else props.onDismiss()
        })
        return () => null
      },
    },
  )
  assert.deepEqual(sizes[0], { size: "xlarge", centered: true })
  assert.equal(alerts[0].title, "T-1 — Ship board")
  assert.match(alerts[0].message, /are present/)
})
