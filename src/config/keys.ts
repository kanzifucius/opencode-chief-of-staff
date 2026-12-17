// Configurable TUI shortcuts. Defaults avoid stealing the prompt/dialog when the layer is
// incorrectly global; sidebar layers must also target the sidebar root so Enter / hjkl only
// run while that pane is focused.

export const KEY_DEFAULTS = {
  // Global: open the kanban board (palette / slash also work).
  board: "ctrl+shift+b",
  // Sidebar (active only while the sidebar content renderable is focused).
  sidebarUp: "up,k",
  sidebarDown: "down,j",
  sidebarOpen: "enter,return",
  sidebarBoard: "b",
  sidebarJump: "g",
  sidebarRefresh: "r",
  // Kanban dialog (high-priority layer while the custom dialog is open).
  boardLeft: "left,h",
  boardRight: "right,l",
  boardUp: "up,k",
  boardDown: "down,j",
  boardOpen: "enter,return",
  boardInstall: "i",
  boardDismiss: "escape",
  // Global: open the changes panel. Panel binds apply while it is open.
  diff: "ctrl+shift+d",
  diffUp: "up,k",
  diffDown: "down,j",
  diffScope: "d",
  diffRefresh: "r",
  diffDone: "t",
  diffClose: "q",
} as const;

export type KeyName = keyof typeof KEY_DEFAULTS;
export type KeysConfig = { [K in KeyName]: string };

// Stable keymap command ids (also usable as OpenCode cli.json keybind ids).
export const KEY_COMMANDS = {
  board: "chief.board",
  sidebarUp: "chief.sidebar.up",
  sidebarDown: "chief.sidebar.down",
  sidebarOpen: "chief.sidebar.open",
  sidebarBoard: "chief.sidebar.board",
  sidebarJump: "chief.sidebar.jump",
  sidebarRefresh: "chief.sidebar.refresh",
  boardLeft: "chief.board.left",
  boardRight: "chief.board.right",
  boardUp: "chief.board.up",
  boardDown: "chief.board.down",
  boardOpen: "chief.board.open",
  boardInstall: "chief.board.install",
  boardDismiss: "chief.board.dismiss",
  diff: "chief.diff",
  diffUp: "chief.diff.up",
  diffDown: "chief.diff.down",
  diffScope: "chief.diff.scope",
  diffRefresh: "chief.diff.refresh",
  diffDone: "chief.diff.done",
  diffClose: "chief.diff.close",
} as const;

// Flat Config field names for the keys.* group (internal Config stays flat).
export const KEY_FLAT_FIELDS = {
  board: "keyBoard",
  sidebarUp: "keySidebarUp",
  sidebarDown: "keySidebarDown",
  sidebarOpen: "keySidebarOpen",
  sidebarBoard: "keySidebarBoard",
  sidebarJump: "keySidebarJump",
  sidebarRefresh: "keySidebarRefresh",
  boardLeft: "keyBoardLeft",
  boardRight: "keyBoardRight",
  boardUp: "keyBoardUp",
  boardDown: "keyBoardDown",
  boardOpen: "keyBoardOpen",
  boardInstall: "keyBoardInstall",
  boardDismiss: "keyBoardDismiss",
  diff: "keyDiff",
  diffUp: "keyDiffUp",
  diffDown: "keyDiffDown",
  diffScope: "keyDiffScope",
  diffRefresh: "keyDiffRefresh",
  diffDone: "keyDiffDone",
  diffClose: "keyDiffClose",
} as const satisfies Record<KeyName, string>;

export type KeyFlatField = (typeof KEY_FLAT_FIELDS)[KeyName];

export const KEY_FLAT_DEFAULTS = {
  keyBoard: KEY_DEFAULTS.board,
  keySidebarUp: KEY_DEFAULTS.sidebarUp,
  keySidebarDown: KEY_DEFAULTS.sidebarDown,
  keySidebarOpen: KEY_DEFAULTS.sidebarOpen,
  keySidebarBoard: KEY_DEFAULTS.sidebarBoard,
  keySidebarJump: KEY_DEFAULTS.sidebarJump,
  keySidebarRefresh: KEY_DEFAULTS.sidebarRefresh,
  keyBoardLeft: KEY_DEFAULTS.boardLeft,
  keyBoardRight: KEY_DEFAULTS.boardRight,
  keyBoardUp: KEY_DEFAULTS.boardUp,
  keyBoardDown: KEY_DEFAULTS.boardDown,
  keyBoardOpen: KEY_DEFAULTS.boardOpen,
  keyBoardInstall: KEY_DEFAULTS.boardInstall,
  keyBoardDismiss: KEY_DEFAULTS.boardDismiss,
  keyDiff: KEY_DEFAULTS.diff,
  keyDiffUp: KEY_DEFAULTS.diffUp,
  keyDiffDown: KEY_DEFAULTS.diffDown,
  keyDiffScope: KEY_DEFAULTS.diffScope,
  keyDiffRefresh: KEY_DEFAULTS.diffRefresh,
  keyDiffDone: KEY_DEFAULTS.diffDone,
  keyDiffClose: KEY_DEFAULTS.diffClose,
} as const satisfies Record<KeyFlatField, string>;

// Dialog-owned layers should outrank global/base bindings (OpenCode dialog layers use 1000).
export const DIALOG_KEY_PRIORITY = 1000;

// Empty / "none" disables the binding (KeymapCommand.bind: false).
export function bindOf(value: string | undefined): string | false {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "none") return false;
  return trimmed;
}

export function keyLabel(value: string | undefined): string {
  const bind = bindOf(value);
  if (bind === false) return "—";
  const first = bind.split(",")[0]?.trim() || bind;
  if (first === "enter" || first === "return") return "↵";
  if (first === "escape") return "Esc";
  if (first === "up") return "↑";
  if (first === "down") return "↓";
  if (first === "left") return "←";
  if (first === "right") return "→";
  return first;
}

export function sidebarHints(keys: {
  keySidebarBoard: string;
  keySidebarOpen: string;
  keySidebarJump: string;
}): string {
  return `${keyLabel(keys.keySidebarBoard)} board  ${keyLabel(keys.keySidebarOpen)} slice  ${keyLabel(keys.keySidebarJump)} child`;
}

export function boardHints(keys: {
  keyBoardLeft: string;
  keyBoardRight: string;
  keyBoardUp: string;
  keyBoardDown: string;
  keyBoardOpen: string;
  keyBoardInstall: string;
  keyBoardDismiss: string;
}): string {
  return `${keyLabel(keys.keyBoardLeft)}${keyLabel(keys.keyBoardRight)} columns  ${keyLabel(keys.keyBoardUp)}${keyLabel(keys.keyBoardDown)} cards  ${keyLabel(keys.keyBoardOpen)} slice  ${keyLabel(keys.keyBoardInstall)} install  ${keyLabel(keys.keyBoardDismiss)}`;
}

export function keysFromConfig(cfg: Record<KeyFlatField, string>): KeysConfig {
  return {
    board: cfg.keyBoard,
    sidebarUp: cfg.keySidebarUp,
    sidebarDown: cfg.keySidebarDown,
    sidebarOpen: cfg.keySidebarOpen,
    sidebarBoard: cfg.keySidebarBoard,
    sidebarJump: cfg.keySidebarJump,
    sidebarRefresh: cfg.keySidebarRefresh,
    boardLeft: cfg.keyBoardLeft,
    boardRight: cfg.keyBoardRight,
    boardUp: cfg.keyBoardUp,
    boardDown: cfg.keyBoardDown,
    boardOpen: cfg.keyBoardOpen,
    boardInstall: cfg.keyBoardInstall,
    boardDismiss: cfg.keyBoardDismiss,
    diff: cfg.keyDiff,
    diffUp: cfg.keyDiffUp,
    diffDown: cfg.keyDiffDown,
    diffScope: cfg.keyDiffScope,
    diffRefresh: cfg.keyDiffRefresh,
    diffDone: cfg.keyDiffDone,
    diffClose: cfg.keyDiffClose,
  };
}

// Known conflicts with OpenCode defaults when a layer is global (not target-scoped / not dialog-priority).
export const KEY_CONFLICTS = {
  enter: [
    "input.submit",
    "dialog.select.submit",
    "prompt.autocomplete.select",
    "plugins.toggle",
  ],
  up: ["input.move.up", "prompt.history.previous", "dialog.select.prev"],
  down: ["input.move.down", "prompt.history.next", "dialog.select.next"],
  k: ["composer.terminal.up", "diff.up"],
  j: ["composer.terminal.down", "diff.down"],
  b: ["diff.toggle_file_tree"],
  g: ["session.timeline (leader)"],
  r: ["session.redo (leader)"],
  escape: ["session.interrupt", "diff.close"],
  d: ["diff.switch_source (built-in /diff viewer)"],
} as const;

export function diffHints(keys: {
  keyDiffUp: string;
  keyDiffDown: string;
  keyDiffScope: string;
  keyDiffRefresh: string;
  keyDiffDone: string;
  keyDiffClose: string;
}): string {
  return diffHintParts(keys)
    .map(([key, label]) => `${key} ${label}`)
    .join("  ");
}

// Key and label pairs for the changes panel footer, so the view can style keys apart from labels.
export function diffHintParts(keys: Parameters<typeof diffHints>[0]) {
  return [
    [`${keyLabel(keys.keyDiffUp)}${keyLabel(keys.keyDiffDown)}`, "files"],
    [keyLabel(keys.keyDiffScope), "branch/working"],
    [keyLabel(keys.keyDiffRefresh), "refresh"],
    [keyLabel(keys.keyDiffDone), "done tasks"],
    [keyLabel(keys.keyDiffClose), "close"],
  ] as const;
}
