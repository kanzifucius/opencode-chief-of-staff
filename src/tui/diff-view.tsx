/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo, createSignal, onMount } from "solid-js";
import { usePlugin } from "@opencode/plugin/tui";
import type { PanelInput } from "@opencode/plugin/tui/context";
import {
  changeLines,
  countLabel,
  lineLabel,
  moveFile,
  nextScope,
  type DiffScope,
  type SessionChanges,
} from "./diff-data.ts";
import {
  KEY_FLAT_DEFAULTS,
  diffHints,
  type KeyFlatField,
} from "../config/keys.ts";
import { diffKeyLayer } from "./keymaps.ts";

export type DiffKeys = Pick<
  Record<KeyFlatField, string>,
  | "keyDiffUp"
  | "keyDiffDown"
  | "keyDiffScope"
  | "keyDiffRefresh"
  | "keyDiffDone"
  | "keyDiffClose"
>;

export type ChangesPanelProps = {
  load: (
    scope: DiffScope,
    includeDone: boolean,
  ) => Promise<SessionChanges | undefined>;
  keys?: Partial<DiffKeys>;
};

// Rows of the tree shown at once around the cursor.
const TREE_WINDOW = 24;

function patchLines(patch: string) {
  return patch.split("\n");
}

function ChangesPanel(props: ChangesPanelProps & { panel: PanelInput }) {
  const ctx = usePlugin();
  const keys = (): DiffKeys => ({
    keyDiffUp: props.keys?.keyDiffUp ?? KEY_FLAT_DEFAULTS.keyDiffUp,
    keyDiffDown: props.keys?.keyDiffDown ?? KEY_FLAT_DEFAULTS.keyDiffDown,
    keyDiffScope: props.keys?.keyDiffScope ?? KEY_FLAT_DEFAULTS.keyDiffScope,
    keyDiffRefresh:
      props.keys?.keyDiffRefresh ?? KEY_FLAT_DEFAULTS.keyDiffRefresh,
    keyDiffDone: props.keys?.keyDiffDone ?? KEY_FLAT_DEFAULTS.keyDiffDone,
    keyDiffClose: props.keys?.keyDiffClose ?? KEY_FLAT_DEFAULTS.keyDiffClose,
  });
  const [scope, setScope] = createSignal<DiffScope>("branch");
  const [showDone, setShowDone] = createSignal(false);
  const [changes, setChanges] = createSignal<SessionChanges | undefined>();
  const [loading, setLoading] = createSignal(true);
  const [cursor, setCursor] = createSignal(-1);

  const lines = createMemo(() => (changes() ? changeLines(changes()!) : []));
  const selected = () => {
    const line = lines()[cursor()];
    return line?.kind === "file" ? line : undefined;
  };
  const windowed = createMemo(() => {
    const all = lines();
    const start = Math.max(
      0,
      Math.min(
        cursor() - Math.floor(TREE_WINDOW / 2),
        all.length - TREE_WINDOW,
      ),
    );
    return all
      .slice(start, start + TREE_WINDOW)
      .map((line, offset) => ({ line, index: start + offset }));
  });

  const reload = async (next: DiffScope = scope()) => {
    setLoading(true);
    const result = await props.load(next, showDone());
    setChanges(result);
    setCursor(result ? moveFile(changeLines(result), -1, 1) : -1);
    setLoading(false);
  };
  onMount(() => {
    props.panel.focus?.();
    void reload();
  });

  ctx.keymap.layer(() =>
    diffKeyLayer(keys(), {
      up: () => setCursor((current) => moveFile(lines(), current, -1)),
      down: () => setCursor((current) => moveFile(lines(), current, 1)),
      scope: () => {
        const next = nextScope(scope());
        setScope(next);
        void reload(next);
      },
      refresh: () => void reload(),
      done: () => {
        setShowDone((current) => !current);
        void reload();
      },
      close: () => props.panel.close(),
    }),
  );

  const colour = (text: string) => {
    if (text.startsWith("+++") || text.startsWith("---"))
      return ctx.theme.text.muted;
    if (text.startsWith("@@")) return ctx.theme.diff.text.hunkHeader;
    if (text.startsWith("+")) return ctx.theme.diff.text.added;
    if (text.startsWith("-")) return ctx.theme.diff.text.removed;
    return ctx.theme.diff.text.context;
  };

  return (
    <box flexDirection="column" width="100%" height="100%" focusable>
      <text fg={ctx.theme.text.base}>
        Changes · {scope()} · {showDone() ? "with done tasks" : "open tasks"} ·{" "}
        {changes()
          ? `${changes()!.files} files ${countLabel(changes()!.additions, changes()!.deletions)}`
          : "…"}
        {loading() ? "  loading" : ""}
      </text>
      <Show when={!loading() && changes() && !changes()!.repos.length}>
        <text fg={ctx.theme.text.muted}>
          {showDone()
            ? "No task worktrees or local changes in this session."
            : "No open tasks with a worktree. Press the done-tasks key to include finished ones."}
        </text>
      </Show>
      <box flexDirection="row" flexGrow={1} gap={2}>
        <box flexDirection="column" width="40%">
          <For each={windowed()}>
            {(item) => (
              <text
                fg={
                  item.index === cursor()
                    ? ctx.theme.text.base
                    : item.line.kind === "file"
                      ? ctx.theme.text.muted
                      : ctx.theme.text.base
                }
              >
                {item.index === cursor() ? "›" : " "}
                {lineLabel(item.line)}
              </text>
            )}
          </For>
        </box>
        <scrollbox flexGrow={1}>
          <Show
            when={selected()}
            fallback={
              <text fg={ctx.theme.text.muted}>
                Select a file to see its diff.
              </text>
            }
          >
            {(line) => (
              <box flexDirection="column">
                <text fg={ctx.theme.text.base}>
                  {line().task.repo} · {line().task.task} · {line().file.file}
                </text>
                <Show when={line().file.more}>
                  <text fg={ctx.theme.text.muted}>
                    Large file: the patch is truncated.
                  </text>
                </Show>
                <For each={patchLines(line().file.patch)}>
                  {(text) => <text fg={colour(text)}>{text}</text>}
                </For>
              </box>
            )}
          </Show>
        </scrollbox>
      </box>
      <text fg={ctx.theme.text.muted}>{diffHints(keys())}</text>
    </box>
  );
}

export const CHANGES_PANEL = "chief.changes";

export function createChangesRender(props: ChangesPanelProps) {
  return (panel: PanelInput) => (
    <Show when={panel.name === CHANGES_PANEL}>
      <ChangesPanel {...props} panel={panel} />
    </Show>
  );
}
