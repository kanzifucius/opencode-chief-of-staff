/** @jsxImportSource @opentui/solid */
import {
  For,
  Match,
  Show,
  Switch,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import { SyntaxStyle } from "@opentui/core";
import { usePlugin } from "@opencode/plugin/tui";
import type { PanelInput } from "@opencode/plugin/tui/context";
import {
  changeLines,
  fileMark,
  filetypeFor,
  moveFile,
  nextScope,
  taskName,
  type ChangeLine,
  type DiffScope,
  type FileChange,
  type SessionChanges,
} from "./diff-data.ts";
import {
  KEY_FLAT_DEFAULTS,
  diffHintParts,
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
const TREE_WINDOW = 30;

const SYNTAX_TOKENS = [
  "comment",
  "keyword",
  "function",
  "variable",
  "string",
  "number",
  "type",
  "operator",
  "punctuation",
] as const;

function splitPath(file: string) {
  const slash = file.lastIndexOf("/");
  return slash < 0
    ? { dir: "", name: file }
    : { dir: file.slice(0, slash + 1), name: file.slice(slash + 1) };
}

function ChangesPanel(props: ChangesPanelProps & { panel: PanelInput }) {
  const ctx = usePlugin();
  const theme = () => ctx.theme;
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
  const [showDone, setShowDone] = createSignal(true);
  const [changes, setChanges] = createSignal<SessionChanges | undefined>();
  const [loading, setLoading] = createSignal(true);
  const [cursor, setCursor] = createSignal(-1);

  // Syntax colours from the active theme. A host without native styles falls back to plain diff text.
  const syntax = createMemo<SyntaxStyle | undefined>((previous) => {
    previous?.destroy();
    try {
      return SyntaxStyle.fromStyles(
        Object.fromEntries(
          SYNTAX_TOKENS.map((token) => [token, { fg: theme().syntax[token] }]),
        ),
        ctx.renderer.nativeScene,
      );
    } catch {
      return undefined;
    }
  });
  onCleanup(() => syntax()?.destroy());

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

  const markColour = (status: FileChange["status"]) =>
    status === "added"
      ? theme().diff.text.added
      : status === "deleted"
        ? theme().diff.text.removed
        : theme().text.feedback.warning.base;

  const Counts = (counts: { additions: number; deletions: number }) => (
    <>
      <span style={{ fg: theme().diff.text.added }}>+{counts.additions}</span>
      <span style={{ fg: theme().text.faint }}> </span>
      <span style={{ fg: theme().diff.text.removed }}>−{counts.deletions}</span>
    </>
  );

  const Pill = (pill: { label: string; active?: boolean }) => (
    <span
      style={{
        fg: pill.active ? theme().text.action.primary.base : theme().text.muted,
        bg: theme().background.raised.high,
      }}
    >
      {` ${pill.label} `}
    </span>
  );

  const TreeRow = (row: { line: ChangeLine; active: boolean }) => (
    <box
      flexDirection="row"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={row.active ? theme().background.selection : undefined}
    >
      <Switch>
        <Match when={row.line.kind === "repo" && row.line}>
          {(line) => (
            <text wrapMode="none" truncate>
              <b style={{ fg: theme().text.action.primary.base }}>
                {"▾ "}
                {line().repo.repo}
              </b>
              <span>{"  "}</span>
              <Counts
                additions={line().repo.additions}
                deletions={line().repo.deletions}
              />
            </text>
          )}
        </Match>
        <Match when={row.line.kind === "task" && row.line}>
          {(line) => (
            <text wrapMode="none" truncate>
              <span style={{ fg: theme().text.faint }}>{"  ● "}</span>
              <b style={{ fg: theme().text.base }}>{line().task.task}</b>
              <Show
                when={
                  line().task.title && line().task.title !== line().task.task
                }
              >
                <span style={{ fg: theme().text.muted }}>
                  {" "}
                  {taskName(line().task).slice(line().task.task.length + 1)}
                </span>
              </Show>
              <span>{"  "}</span>
              <Switch
                fallback={
                  <Counts
                    additions={line().task.additions}
                    deletions={line().task.deletions}
                  />
                }
              >
                <Match when={line().task.error}>
                  <span style={{ fg: theme().text.feedback.error.base }}>
                    ! {line().task.error}
                  </span>
                </Match>
                <Match when={!line().task.files.length}>
                  <span style={{ fg: theme().text.faint }}>no changes</span>
                </Match>
              </Switch>
            </text>
          )}
        </Match>
        <Match when={row.line.kind === "file" && row.line}>
          {(line) => {
            const path = () => splitPath(line().file.file);
            return (
              <text wrapMode="none" truncate>
                <span>{"    "}</span>
                <b style={{ fg: markColour(line().file.status) }}>
                  {fileMark(line().file.status)}
                </b>
                <span> </span>
                <span style={{ fg: theme().text.faint }}>{path().dir}</span>
                <span
                  style={{
                    fg: row.active ? theme().text.base : theme().text.muted,
                  }}
                >
                  {path().name}
                </span>
                <span>{"  "}</span>
                <Counts
                  additions={line().file.additions}
                  deletions={line().file.deletions}
                />
              </text>
            );
          }}
        </Match>
      </Switch>
    </box>
  );

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={theme().background.base}
      focusable
    >
      <box
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={theme().background.raised.base}
      >
        <text wrapMode="none">
          <b style={{ fg: theme().text.action.primary.base }}>Changes</b>
          <span>{"  "}</span>
          <Pill label="branch" active={scope() === "branch"} />
          <span> </span>
          <Pill label="working" active={scope() === "working"} />
          <span>{"  "}</span>
          <Pill label={showDone() ? "all tasks" : "open tasks"} active />
        </text>
        <text wrapMode="none">
          <Show
            when={!loading() && changes()}
            fallback={
              <span style={{ fg: theme().text.feedback.info.base }}>
                loading…
              </span>
            }
          >
            {(current) => (
              <>
                <span style={{ fg: theme().text.muted }}>
                  {current().files} files{"  "}
                </span>
                <Counts
                  additions={current().additions}
                  deletions={current().deletions}
                />
              </>
            )}
          </Show>
        </text>
      </box>
      <Show
        when={!loading() && changes() && !changes()!.repos.length}
        fallback={
          <box flexDirection="row" flexGrow={1} gap={1} padding={1}>
            <box
              flexDirection="column"
              width="38%"
              border
              borderStyle="rounded"
              borderColor={theme().border.base}
              title=" Files "
              titleColor={theme().text.muted}
            >
              <For each={windowed()}>
                {(item) => (
                  <TreeRow line={item.line} active={item.index === cursor()} />
                )}
              </For>
            </box>
            <box
              flexDirection="column"
              flexGrow={1}
              border
              borderStyle="rounded"
              borderColor={
                selected()
                  ? theme().text.action.primary.base
                  : theme().border.base
              }
              title={
                selected()
                  ? ` ${selected()!.task.repo} · ${selected()!.task.task} · ${selected()!.file.file} `
                  : " Diff "
              }
              titleColor={theme().text.base}
            >
              <Show
                when={selected()}
                fallback={
                  <box padding={1}>
                    <text fg={theme().text.muted}>
                      Select a file to see its diff.
                    </text>
                  </box>
                }
              >
                {(line) => (
                  <>
                    <Show when={line().file.more}>
                      <box
                        paddingLeft={1}
                        backgroundColor={
                          theme().background.feedback.warning.base
                        }
                      >
                        <text fg={theme().text.feedback.warning.base}>
                          Large file: the patch is truncated.
                        </text>
                      </box>
                    </Show>
                    <scrollbox flexGrow={1}>
                      <diff
                        diff={line().file.patch}
                        view="unified"
                        filetype={filetypeFor(line().file.file)}
                        syntaxStyle={syntax()}
                        showLineNumbers
                        wrapMode="none"
                        fg={theme().diff.text.context}
                        lineNumberFg={theme().diff.lineNumber.text}
                        addedBg={theme().diff.background.added}
                        removedBg={theme().diff.background.removed}
                        contextBg={theme().diff.background.context}
                        addedContentBg={theme().diff.background.added}
                        removedContentBg={theme().diff.background.removed}
                        contextContentBg={theme().diff.background.context}
                        addedSignColor={theme().diff.text.added}
                        removedSignColor={theme().diff.text.removed}
                        addedLineNumberBg={
                          theme().diff.lineNumber.background.added
                        }
                        removedLineNumberBg={
                          theme().diff.lineNumber.background.removed
                        }
                      />
                    </scrollbox>
                  </>
                )}
              </Show>
            </box>
          </box>
        }
      >
        <box
          flexGrow={1}
          padding={2}
          alignItems="center"
          justifyContent="center"
        >
          <text fg={theme().text.muted}>
            {showDone()
              ? "No task worktrees or local changes in this session."
              : "No open tasks with a worktree. Press the done-tasks key to include finished ones."}
          </text>
        </box>
      </Show>
      <box
        flexDirection="row"
        paddingLeft={1}
        backgroundColor={theme().background.raised.base}
      >
        <text wrapMode="none">
          <For each={diffHintParts(keys())}>
            {([key, label]) => (
              <>
                <b style={{ fg: theme().text.base }}>{key}</b>
                <span style={{ fg: theme().text.muted }}>
                  {" "}
                  {label}
                  {"   "}
                </span>
              </>
            )}
          </For>
        </text>
      </box>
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
