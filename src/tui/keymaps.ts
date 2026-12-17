import type { Renderable } from "@opentui/core";
import {
  DIALOG_KEY_PRIORITY,
  KEY_COMMANDS,
  KEY_FLAT_DEFAULTS,
  bindOf,
  type KeyFlatField,
} from "../config/keys.ts";

export type SidebarKeyHandlers = {
  up: () => void;
  down: () => void;
  board: () => void;
  open: () => void;
  jump: () => void;
  refresh: () => void;
};

export type BoardKeyHandlers = {
  left: () => void;
  right: () => void;
  up: () => void;
  down: () => void;
  open: () => void;
  install: () => void;
  dismiss: () => void;
};

export type DiffKeyHandlers = {
  up: () => void;
  down: () => void;
  scope: () => void;
  refresh: () => void;
  done: () => void;
  close: () => void;
};

type KeyBag = Partial<Record<KeyFlatField, string>>;

function command(id: string, title: string, bind: string, run: () => void) {
  const key = bindOf(bind);
  return {
    id,
    title,
    group: "Chief of staff",
    ...(key === false ? { bind: false as const } : { bind: key }),
    run,
  };
}

// Sidebar shortcuts must target the sidebar root so Enter / letters never steal the prompt.
export function sidebarKeyLayer(
  keys: KeyBag,
  handlers: SidebarKeyHandlers,
  target: () => Renderable | null | undefined,
) {
  const k = { ...KEY_FLAT_DEFAULTS, ...keys };
  return {
    target,
    commands: [
      command(
        KEY_COMMANDS.sidebarUp,
        "Sidebar: previous row",
        k.keySidebarUp,
        handlers.up,
      ),
      command(
        KEY_COMMANDS.sidebarDown,
        "Sidebar: next row",
        k.keySidebarDown,
        handlers.down,
      ),
      command(
        KEY_COMMANDS.sidebarBoard,
        "Sidebar: open board",
        k.keySidebarBoard,
        handlers.board,
      ),
      command(
        KEY_COMMANDS.sidebarOpen,
        "Sidebar: open task slice",
        k.keySidebarOpen,
        handlers.open,
      ),
      command(
        KEY_COMMANDS.sidebarJump,
        "Sidebar: jump to child session",
        k.keySidebarJump,
        handlers.jump,
      ),
      command(
        KEY_COMMANDS.sidebarRefresh,
        "Sidebar: refresh",
        k.keySidebarRefresh,
        handlers.refresh,
      ),
    ],
  };
}

// Board shortcuts run only while the kanban dialog is mounted, at dialog priority.
export function boardKeyLayer(keys: KeyBag, handlers: BoardKeyHandlers) {
  const k = { ...KEY_FLAT_DEFAULTS, ...keys };
  return {
    priority: DIALOG_KEY_PRIORITY,
    commands: [
      command(
        KEY_COMMANDS.boardLeft,
        "Board: previous column",
        k.keyBoardLeft,
        handlers.left,
      ),
      command(
        KEY_COMMANDS.boardRight,
        "Board: next column",
        k.keyBoardRight,
        handlers.right,
      ),
      command(
        KEY_COMMANDS.boardUp,
        "Board: previous card",
        k.keyBoardUp,
        handlers.up,
      ),
      command(
        KEY_COMMANDS.boardDown,
        "Board: next card",
        k.keyBoardDown,
        handlers.down,
      ),
      command(
        KEY_COMMANDS.boardOpen,
        "Board: open task slice",
        k.keyBoardOpen,
        handlers.open,
      ),
      command(
        KEY_COMMANDS.boardInstall,
        "Board: install chief of staff",
        k.keyBoardInstall,
        handlers.install,
      ),
      command(
        KEY_COMMANDS.boardDismiss,
        "Board: dismiss",
        k.keyBoardDismiss,
        handlers.dismiss,
      ),
    ],
  };
}

// Changes-panel shortcuts. Like the board, they run at dialog priority while the panel is mounted, so they do not depend on focus.
export function diffKeyLayer(keys: KeyBag, handlers: DiffKeyHandlers) {
  const k = { ...KEY_FLAT_DEFAULTS, ...keys };
  return {
    priority: DIALOG_KEY_PRIORITY,
    commands: [
      command(
        KEY_COMMANDS.diffUp,
        "Changes: previous file",
        k.keyDiffUp,
        handlers.up,
      ),
      command(
        KEY_COMMANDS.diffDown,
        "Changes: next file",
        k.keyDiffDown,
        handlers.down,
      ),
      command(
        KEY_COMMANDS.diffScope,
        "Changes: switch branch/working",
        k.keyDiffScope,
        handlers.scope,
      ),
      command(
        KEY_COMMANDS.diffRefresh,
        "Changes: refresh",
        k.keyDiffRefresh,
        handlers.refresh,
      ),
      command(
        KEY_COMMANDS.diffDone,
        "Changes: show or hide done tasks",
        k.keyDiffDone,
        handlers.done,
      ),
      command(
        KEY_COMMANDS.diffClose,
        "Changes: close",
        k.keyDiffClose,
        handlers.close,
      ),
    ],
  };
}
