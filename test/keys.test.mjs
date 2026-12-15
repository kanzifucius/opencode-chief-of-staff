import assert from "node:assert/strict"
import { test } from "node:test"
import {
  KEY_COMMANDS,
  KEY_CONFLICTS,
  KEY_DEFAULTS,
  KEY_FLAT_DEFAULTS,
  bindOf,
  boardHints,
  keyLabel,
  sidebarHints,
} from "../src/config/keys.ts"
import { resetConfigDeprecationWarnings, resolveConfig } from "../src/config/resolve.ts"
import plugin, { TASK_PANEL_KEY } from "../src/tui.ts"

test("default board shortcut stays ctrl+shift+b and matches TASK_PANEL_KEY", () => {
  assert.equal(KEY_DEFAULTS.board, "ctrl+shift+b")
  assert.equal(TASK_PANEL_KEY, KEY_DEFAULTS.board)
  assert.equal(KEY_COMMANDS.board, "chief.board")
})

test("bindOf disables empty and none", () => {
  assert.equal(bindOf("ctrl+shift+b"), "ctrl+shift+b")
  assert.equal(bindOf(" none "), false)
  assert.equal(bindOf(""), false)
  assert.equal(bindOf(undefined), false)
})

test("sidebar and board hints use configured labels", () => {
  assert.match(sidebarHints(KEY_FLAT_DEFAULTS), /b board/)
  assert.match(sidebarHints(KEY_FLAT_DEFAULTS), /↵ slice/)
  assert.match(boardHints(KEY_FLAT_DEFAULTS), /↵ slice/)
  assert.match(boardHints(KEY_FLAT_DEFAULTS), /Esc/)
  assert.equal(keyLabel("enter,return"), "↵")
})

test("keys.* group resolves and flat aliases are ignored with a warning", () => {
  resetConfigDeprecationWarnings()
  const warnings = []
  const grouped = resolveConfig(
    { keys: { board: "ctrl+alt+b", sidebarOpen: "ctrl+enter", boardInstall: "none" } },
    { warn: (message) => warnings.push(message) },
  )
  assert.equal(warnings.length, 0)
  assert.equal(grouped.keyBoard, "ctrl+alt+b")
  assert.equal(grouped.keySidebarOpen, "ctrl+enter")
  assert.equal(grouped.keyBoardInstall, "none")
  assert.equal(bindOf(grouped.keyBoardInstall), false)

  resetConfigDeprecationWarnings()
  const flatWarnings = []
  const flat = resolveConfig({ keyBoard: "alt+b" }, { warn: (message) => flatWarnings.push(message) })
  assert.equal(flat.keyBoard, KEY_DEFAULTS.board)
  assert.match(flatWarnings.join("\n"), /keyBoard.*keys\.board/)
})

test("nullish keys.* fall back to defaults", () => {
  resetConfigDeprecationWarnings()
  const cfg = resolveConfig({ keys: { board: null, sidebarOpen: 12 } })
  assert.equal(cfg.keyBoard, KEY_DEFAULTS.board)
  assert.equal(cfg.keySidebarOpen, KEY_DEFAULTS.sidebarOpen)
})

test("known Enter conflicts are documented for the audit", () => {
  assert.ok(KEY_CONFLICTS.enter.includes("input.submit"))
  assert.ok(KEY_CONFLICTS.enter.includes("dialog.select.submit"))
})

test("TUI board bind follows keys.board and can be disabled", () => {
  const layers = []
  plugin.setup({
    location: undefined,
    options: { keys: { board: "ctrl+alt+shift+b" } },
    keymap: {
      layer(factory) {
        layers.push(factory())
      },
    },
    ui: {
      dialog: {},
      toast: { show() {} },
    },
    attention: { notify: async () => ({ ok: true }) },
  })
  const board = layers[0].commands.find((command) => command.id === "chief.board")
  assert.equal(board.bind, "ctrl+alt+shift+b")
  assert.equal(layers[0].mode, "global")

  const disabled = []
  plugin.setup({
    location: undefined,
    options: { keys: { board: "none" } },
    keymap: {
      layer(factory) {
        disabled.push(factory())
      },
    },
    ui: {
      dialog: {},
      toast: { show() {} },
    },
    attention: { notify: async () => ({ ok: true }) },
  })
  assert.equal(disabled[0].commands.find((command) => command.id === "chief.board").bind, false)
})

test("sidebar keymap layer is target-scoped; board layer uses dialog priority", async () => {
  const { sidebarKeyLayer, boardKeyLayer } = await import("../src/tui/keymaps.ts")
  const { DIALOG_KEY_PRIORITY } = await import("../src/config/keys.ts")
  const target = { id: "sidebar-root" }
  const noop = () => {}
  const sidebar = sidebarKeyLayer(
    { keySidebarOpen: "enter,return", keySidebarBoard: "b" },
    { up: noop, down: noop, board: noop, open: noop, jump: noop, refresh: noop },
    () => target,
  )
  assert.equal(sidebar.target(), target)
  assert.equal(sidebar.commands.find((command) => command.id === KEY_COMMANDS.sidebarOpen).bind, "enter,return")
  assert.equal(sidebar.commands.find((command) => command.id === KEY_COMMANDS.sidebarBoard).bind, "b")

  const board = boardKeyLayer(
    { keyBoardOpen: "enter,return", keyBoardInstall: "none" },
    { left: noop, right: noop, up: noop, down: noop, open: noop, install: noop, dismiss: noop },
  )
  assert.equal(board.priority, DIALOG_KEY_PRIORITY)
  assert.equal(board.commands.find((command) => command.id === KEY_COMMANDS.boardOpen).bind, "enter,return")
  assert.equal(board.commands.find((command) => command.id === KEY_COMMANDS.boardInstall).bind, false)
})
