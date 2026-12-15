import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { taskRows } from "../src/tui/board.ts"
import { resolveConfig } from "../src/config/resolve.ts"
import {
  ensureSessionBrief,
  appendSessionTask,
  saveSessionBrief,
  loadSessionBrief,
  briefKeysForSession,
} from "../src/store/sessions.ts"
import {
  buildSidebarModel,
  footerStatusLine,
  formatSidebarSpend,
  routeKindOf,
  statusGlyph,
  sumOpenSpend,
} from "../src/tui/sidebar.ts"
import { openStore } from "../src/store/paths.ts"
import plugin from "../src/tui.ts"

test("routeKindOf distinguishes mapped, pass-through and built-in labels", () => {
  assert.equal(routeKindOf("agent/pr"), "pass-through")
  assert.equal(routeKindOf("pr"), "mapped")
  assert.equal(routeKindOf("impl/normal"), undefined)
  assert.equal(routeKindOf("review"), undefined)
  assert.equal(routeKindOf(undefined), undefined)
})

test("statusGlyph and spend helpers summarise open tasks", () => {
  assert.equal(statusGlyph("done"), "[x]")
  assert.equal(statusGlyph("needs-decision"), "[!]")
  assert.equal(statusGlyph("queued"), "[ ]")
  const spend = sumOpenSpend([
    {
      status: "running",
      spend: {
        cost: 0.4,
        tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
        sessions: {},
      },
    },
    {
      status: "done",
      spend: {
        cost: 9,
        tokens: { input: 9999, output: 9999, reasoning: 0, cache: { read: 0, write: 0 } },
        sessions: {},
      },
    },
  ])
  assert.equal(spend.cost, 0.4)
  assert.equal(spend.tokens.input, 1000)
  assert.match(formatSidebarSpend(spend, 1), /\$0\.40/)
  assert.match(
    footerStatusLine([
      { task: "a", title: "Auth", status: "needs-decision", spend: { cost: 1.25, tokens: { input: 10, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, sessions: {} } },
    ]),
    /decide 1.*\$1\.25/,
  )
})

test("buildSidebarModel shows session brief title, goal and checklist", () => {
  const model = buildSidebarModel({
    sessionID: "ses_chief",
    brief: {
      session: "ses_chief",
      title: "Invoice rounding sprint",
      status: "open",
      updated: "2026-01-01T00:00:00.000Z",
      goal: "fix half-up cents in the billing service",
      tasks: [
        { id: "ope-10", title: "readable names", open: false, status: "done" },
        { id: "billing-fix", title: "Fix rounding", open: true },
      ],
      body: "",
    },
    rows: [
      {
        task: "ope-10",
        title: "readable names",
        status: "done",
        worktree: "-",
        branch: "-",
        ahead: "0",
        base: "main",
        briefSession: "ses_chief",
      },
      {
        task: "billing-fix",
        title: "Fix rounding",
        status: "needs-decision",
        worktree: "repos/app.wt/billing-fix",
        branch: "feat/billing",
        ahead: "2",
        base: "main",
        agent: "worker",
        model: "github-copilot/tier-mid",
        label: "impl/normal",
        briefSession: "ses_chief",
        session: "ses_child",
        findings: "pending",
        spend: {
          cost: 0.42,
          tokens: { input: 12000, output: 3000, reasoning: 0, cache: { read: 0, write: 0 } },
          sessions: {},
        },
      },
    ],
  })
  assert.equal(model.kind, "chief")
  assert.equal(model.brief?.title, "Invoice rounding sprint")
  assert.match(model.brief?.goal ?? "", /half-up/)
  assert.equal(model.tasks.length, 2)
  assert.equal(model.tasks[1].glyph, "[!]")
  assert.equal(model.agents[0]?.agent, "worker")
  assert.equal(model.agents[0]?.tag, undefined)
  assert.match(model.trees[0]?.branch ?? "", /feat\/billing/)
  assert.match(model.spendLine ?? "", /\$0\.42/)
  assert.deepEqual(model.attention.decide, ["billing-fix"])
  assert.deepEqual(model.attention.findings, ["billing-fix"])
  assert.deepEqual(model.attention.needsPr, [])
})

test("buildSidebarModel lists needsPr and PR labels on trees", () => {
  const model = buildSidebarModel({
    rows: [
      {
        task: "ship-it",
        title: "Ship",
        status: "done",
        worktree: "repos/app.wt/ship-it",
        branch: "task/ship-it",
        ahead: "3",
        base: "main",
      },
      {
        task: "open-pr",
        title: "Open",
        status: "running",
        worktree: "repos/app.wt/open-pr",
        branch: "task/open-pr",
        ahead: "1",
        base: "main",
        prNumber: 44,
        prUrl: "https://github.com/org/repo/pull/44",
      },
    ],
  })
  assert.deepEqual(model.attention.needsPr, ["ship-it"])
  assert.equal(model.trees.find((tree) => tree.task === "open-pr")?.pr, "PR#44")
})

test("buildSidebarModel marks mapped and pass-through agents", () => {
  const mapped = buildSidebarModel({
    rows: [
      {
        task: "t1",
        title: "PR",
        status: "running",
        worktree: "-",
        branch: "-",
        ahead: "0",
        base: "main",
        agent: "pr",
        label: "pr",
        model: "provider/model",
      },
    ],
  })
  assert.equal(mapped.agents[0]?.tag, "mapped")
  const pass = buildSidebarModel({
    rows: [
      {
        task: "t2",
        title: "Agent",
        status: "running",
        worktree: "-",
        branch: "-",
        ahead: "0",
        base: "main",
        agent: "senior",
        label: "agent/senior",
      },
    ],
  })
  assert.equal(pass.agents[0]?.tag, "pass-through")
})

test("buildSidebarModel uses a compact child view for bound sessions", () => {
  const model = buildSidebarModel({
    sessionID: "ses_child",
    brief: {
      session: "ses_chief",
      title: "Parent sprint",
      status: "open",
      updated: "2026-01-01T00:00:00.000Z",
      tasks: [{ id: "t1", title: "Work", open: true }],
      body: "",
    },
    rows: [
      {
        task: "t1",
        title: "Work",
        status: "running",
        worktree: "-",
        branch: "-",
        ahead: "0",
        base: "main",
        session: "ses_child",
        briefSession: "ses_chief",
        model: "github-copilot/tier-mid",
      },
    ],
  })
  assert.equal(model.kind, "child")
  assert.equal(model.child?.task, "t1")
  assert.equal(model.child?.briefTitle, "Parent sprint")
})

test("taskRows expose model, spend and session fields for the sidebar", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-sidebar-"))
  const store = openStore(home)
  await mkdir(store.file("sessions", "_unbound", "tasks"), { recursive: true })
  await mkdir(store.file("index"), { recursive: true })
  await writeFile(store.file("index", "billing-fix"), "sessions/_unbound\n")
  await writeFile(
    store.file("sessions", "_unbound", "tasks", "billing-fix.md"),
    [
      "---",
      "status: running",
      "title: Fix rounding",
      "brief_session: ses_chief",
      "session: ses_child",
      "label: agent/pr",
      "agent: pr",
      "model: github-copilot/tier-mid",
      "tier: mid",
      "verify: fail",
      "verify_detail: npm test",
      `spend: ${JSON.stringify({ cost: 0.5, tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, sessions: {} })}`,
      "---",
      "",
    ].join("\n"),
  )
  const rows = await taskRows(store)
  assert.equal(rows[0].model, "github-copilot/tier-mid")
  assert.equal(rows[0].session, "ses_child")
  assert.equal(rows[0].verify, "fail")
  assert.equal(rows[0].spend?.cost, 0.5)
  assert.equal(routeKindOf(rows[0].label), "pass-through")
})

test("sidebar projection reads a real session brief from disk", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-sidebar-brief-"))
  const store = openStore(home)
  await ensureSessionBrief(store, "ses_chief", { title: "Sprint" })
  let brief = await loadSessionBrief(store, "ses_chief")
  brief = await saveSessionBrief(store, { ...brief, goal: "Ship the sidebar", scope: "TUI only" })
  await appendSessionTask(store, "ses_chief", {
    id: "sidebar-ui",
    title: "Sidebar UI",
    open: true,
    doneWhen: "`npm test`",
  })
  await mkdir(store.file("sessions", "ses_chief", "tasks"), { recursive: true })
  await mkdir(store.file("index"), { recursive: true })
  await writeFile(store.file("index", "sidebar-ui"), "sessions/ses_chief\n")
  await writeFile(
    store.file("sessions", "ses_chief", "tasks", "sidebar-ui.md"),
    ["---", "status: queued", "title: Sidebar UI", "brief_session: ses_chief", "---", ""].join("\n"),
  )
  const rows = await taskRows(store)
  brief = await loadSessionBrief(store, "ses_chief")
  const model = buildSidebarModel({ rows, sessionID: "ses_chief", brief })
  assert.equal(model.brief?.title, "Sprint")
  assert.match(model.brief?.goal ?? "", /Ship the sidebar/)
  assert.equal(model.tasks[0]?.id, "sidebar-ui")
})

test("sidebar filters slug-keyed briefs with briefKeysForSession", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "chief-sidebar-slug-"))
  const store = openStore(home)
  await ensureSessionBrief(store, "ses_chief", { title: "Slug sprint", slug: "ope-sprint-14" })
  await appendSessionTask(store, "ope-sprint-14", {
    id: "slug-task",
    title: "Slug task",
    open: true,
    doneWhen: "`npm test`",
  })
  await mkdir(store.file("sessions", "ope-sprint-14", "tasks"), { recursive: true })
  await mkdir(store.file("sessions", "_unbound", "tasks"), { recursive: true })
  await mkdir(store.file("index"), { recursive: true })
  await writeFile(store.file("index", "slug-task"), "sessions/ope-sprint-14\n")
  await writeFile(store.file("index", "other-task"), "sessions/_unbound\n")
  await writeFile(
    store.file("sessions", "ope-sprint-14", "tasks", "slug-task.md"),
    ["---", "status: queued", "title: Slug task", "brief_session: ope-sprint-14", "---", ""].join("\n"),
  )
  await writeFile(
    store.file("sessions", "_unbound", "tasks", "other-task.md"),
    ["---", "status: queued", "title: Other", "brief_session: other-brief", "---", ""].join("\n"),
  )
  const rows = await taskRows(store)
  const brief = await loadSessionBrief(store, "ope-sprint-14")
  const briefKeys = await briefKeysForSession(store, "ses_chief")
  const model = buildSidebarModel({
    rows,
    sessionID: "ses_chief",
    brief,
    briefKeys,
    sessionOnly: true,
  })
  assert.equal(model.kind, "chief")
  assert.deepEqual(model.tasks.map((task) => task.id), ["slug-task"])
})

test("a closed brief is marked closed and the strip says so", () => {
  const model = buildSidebarModel({
    sessionID: "ses_chief",
    brief: {
      session: "ses_chief",
      title: "Invoice rounding sprint",
      status: "closed",
      updated: "2026-01-01T00:00:00.000Z",
      goal: "fix half-up cents",
      tasks: [{ id: "billing-fix", title: "Fix rounding", open: false, status: "done" }],
      body: "",
    },
    rows: [],
  })
  assert.equal(model.kind, "chief")
  assert.equal(model.brief?.closed, true)
  assert.equal(model.brief?.title, "Invoice rounding sprint")
  assert.equal(model.strip, "Chief: brief closed")
  assert.equal(model.footer, "Chief: brief closed")
  assert.equal(model.tasks[0]?.status, "done")
})

test("sidebar session view hides tasks bound to other briefs", () => {
  const mine = {
    task: "mine",
    title: "Mine",
    status: "queued",
    worktree: "-",
    branch: "-",
    ahead: "0",
    base: "main",
    briefSession: "ses_chief",
  }
  const other = {
    task: "other",
    title: "Other",
    status: "running",
    worktree: "repos/app.wt/other",
    branch: "feat/other",
    ahead: "1",
    base: "main",
    agent: "worker",
    briefSession: "ses_other",
  }
  const filtered = buildSidebarModel({
    sessionID: "ses_chief",
    rows: [mine, other],
    brief: {
      session: "ses_chief",
      title: "This session",
      status: "open",
      updated: "2026-01-01T00:00:00.000Z",
      tasks: [{ id: "mine", title: "Mine", open: true }],
      body: "",
    },
  })
  assert.deepEqual(filtered.tasks.map((task) => task.id), ["mine"])
  assert.deepEqual(filtered.agents, [])
  assert.deepEqual(filtered.trees, [])

  const empty = buildSidebarModel({
    sessionID: "ses_new",
    rows: [mine, other],
  })
  assert.equal(empty.kind, "empty")
  assert.deepEqual(empty.tasks, [])
  assert.equal(empty.strip, "Chief: no open tasks")

  const all = buildSidebarModel({
    sessionID: "ses_new",
    sessionOnly: false,
    rows: [mine, other],
  })
  assert.deepEqual(all.tasks.map((task) => task.id), ["mine", "other"])
})

test("TUI setup with sidebar enabled stays safe on a stub host without TSX", async () => {
  const commands = []
  const slots = []
  const cleanup = plugin.setup({
    location: undefined,
    options: { sidebar: true, sidebarFooterStatus: true },
    keymap: {
      layer(factory) {
        commands.push(...factory().commands)
      },
    },
    ui: {
      dialog: { alert: async () => {} },
      toast: { show() {} },
      slot(claim) {
        slots.push(claim)
        return () => {}
      },
      tabs: { enabled: () => false, list: () => [] },
      panel: { current: () => undefined },
      router: { navigate() {} },
    },
    attention: { notify: async () => ({ ok: true }) },
    storage: {
      memory(_key, { initial }) {
        let value = structuredClone(initial)
        return [
          value,
          (mutate) => {
            mutate(value)
          },
        ]
      },
    },
  })
  assert.equal(commands.find((command) => command.id === "chief.board").slash.name, "chief-board")
  // Dynamic import of sidebar-view.tsx is skipped on stub Node (no JSX loader); must not throw.
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(Array.isArray(slots), true)
  cleanup?.()
})

test("sidebar and footer slots can be switched off", async () => {
  const slots = []
  const cleanup = plugin.setup({
    location: undefined,
    options: { sidebar: false, sidebarFooterStatus: false },
    keymap: { layer() {} },
    ui: {
      dialog: {},
      toast: { show() {} },
      slot(claim) {
        slots.push(claim)
        return () => {}
      },
    },
    attention: { notify: async () => ({ ok: true }) },
  })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(slots.length, 0)
  assert.equal(resolveConfig({ sidebar: { enabled: false } }).sidebar, false)
  cleanup?.()
})
