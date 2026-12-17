import type { Plugin } from "@opencode/plugin/tui";
import {
  docKeysForSession,
  filterRowsBySession,
  needsDecision,
  presentBoard,
  taskSliceScreen,
  taskRows,
  type BoardDialog,
  type TaskRow,
} from "./tui/board.ts";
import {
  PACKAGE,
  resolveConfig,
  stateDirOf,
  type Config,
  type SidebarSection,
} from "./config/resolve.ts";
import { KEY_COMMANDS, KEY_DEFAULTS, bindOf } from "./config/keys.ts";
import { findSessionDoc, resolveTaskDoc } from "./store/sessions.ts";
import {
  buildSidebarModel,
  footerStatusLine,
  type SidebarModel,
} from "./tui/sidebar.ts";
import {
  countsByTask,
  loadSessionChanges,
  type DiffClient,
  type DiffScope,
} from "./tui/diff-data.ts";
import { findHome, openStore, type Store } from "./store/paths.ts";

async function boardRender() {
  // Loaded only when the board opens so Node stub-host tests can import this file without JSX.
  const { createBoardRender } = await import("./tui/board-view.tsx");
  return createBoardRender;
}

async function sidebarUi() {
  return import("./tui/sidebar-view.tsx");
}

async function diffUi() {
  return import("./tui/diff-view.tsx");
}

// Default global board shortcut (override with keys.board / keyBoard).
export const TASK_PANEL_KEY = KEY_DEFAULTS.board;

const SIDEBAR_POLL_MS = 20_000;
const REFRESH_DEBOUNCE_MS = 400;

type LiveState = {
  rows: TaskRow[];
  model: SidebarModel;
  missingHome: boolean;
  sessionID: string;
  taskTotal: number;
  sections: SidebarSection[];
  sessionOnly: boolean;
  counts: Record<
    string,
    { additions: number; deletions: number; files: number }
  >;
};

async function loadStore(
  here: string,
  options: Record<string, unknown> | undefined,
) {
  const cfg = resolveConfig({ ...options });
  const found = await findHome(here, cfg);
  if (!found.home) return undefined;
  const stateDir = stateDirOf(cfg);
  return { store: openStore(found.home, stateDir), cfg };
}

async function remindIfNeeded(
  ctx: Parameters<Plugin.Definition["setup"]>[0],
  rows: Awaited<ReturnType<typeof taskRows>>,
  seen: Set<string>,
) {
  const strip = footerStatusLine(rows);
  const deciding = rows.filter((row) => row.status === "needs-decision");
  for (const row of deciding) {
    if (seen.has(row.task)) continue;
    seen.add(row.task);
    ctx.ui.toast.show({
      title: "Chief of staff",
      message: `${row.task} needs a decision`,
      variant: "warning",
      duration: 6000,
    });
    await ctx.attention?.notify({
      title: "Chief of staff",
      message: `${row.task} needs a decision`,
      notification: { when: "blurred" },
      sound: { name: "question" as const, when: "blurred" as const },
    });
  }
  for (const id of [...seen]) {
    if (!deciding.some((row) => row.task === id)) seen.delete(id);
  }
  return strip;
}

function activeSessionId(ctx: Parameters<Plugin.Definition["setup"]>[0]) {
  return (
    ctx.ui.tabs?.list?.()?.find((tab) => tab.active)?.sessionID ??
    ctx.ui.panel?.current?.()?.sessionID
  );
}

function emptyLive(sessionID = "", cfg?: Config): LiveState {
  return {
    rows: [],
    model: buildSidebarModel({ rows: [], missingHome: true, sessionID }),
    missingHome: true,
    sessionID,
    taskTotal: 0,
    sections: cfg?.sidebarSections ?? [],
    sessionOnly: cfg?.sidebarSessionOnly ?? true,
    counts: {},
  };
}

// OpenCode loads this file from the package export "./tui". It reads the resolved state folder and draws it.
// It does not route delegations or write docs. /chief-init stays the server command in src/index.ts.
const plugin: Plugin.Definition = {
  id: PACKAGE.name,
  setup(ctx) {
    const seenDecisions = new Set<string>();
    const cleanups: Array<() => void> = [];
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let storeCache: Store | undefined;
    let cfgCache: Config = resolveConfig({ ...ctx.options });

    const memory = ctx.storage?.memory?.("chief.sidebar", {
      initial: emptyLive("", cfgCache),
    });
    let fallback = emptyLive("", cfgCache);
    const readLive = (): LiveState => (memory ? memory[0] : fallback);
    const writeLive = (next: LiveState) => {
      if (memory) {
        memory[1]((draft) => {
          draft.rows = next.rows;
          draft.model = next.model;
          draft.missingHome = next.missingHome;
          draft.sessionID = next.sessionID;
          draft.taskTotal = next.taskTotal;
          draft.sections = next.sections;
          draft.sessionOnly = next.sessionOnly;
          draft.counts = next.counts;
        });
      } else {
        fallback = next;
      }
    };

    const diffClient = (): DiffClient | undefined => {
      const vcs = (ctx.client as { vcs?: DiffClient["vcs"] } | undefined)?.vcs;
      return vcs && typeof vcs.diff === "function" ? { vcs } : undefined;
    };

    // Per-task +/- counts for the sidebar. A failing diff leaves the counts empty.
    const sidebarCounts = async (rows: TaskRow[]) => {
      const client = diffClient();
      if (!client || !cfgCache.sidebar) return {};
      try {
        return countsByTask(await loadSessionChanges(client, rows, "branch"));
      } catch {
        return {};
      }
    };

    const loadChanges = async (scope: DiffScope, includeDone = false) => {
      const client = diffClient();
      const snapshot = await refresh(activeSessionId(ctx));
      if (!client || snapshot.missingHome || !storeCache) return undefined;
      const viewed = activeSessionId(ctx);
      const docKeys = viewed
        ? await docKeysForSession(storeCache, viewed)
        : undefined;
      const scoped = filterRowsBySession(snapshot.rows, viewed, docKeys);
      return loadSessionChanges(client, scoped, scope, {
        includeDone,
        own: ctx.location?.directory,
      });
    };

    const refresh = async (sessionID?: string) => {
      const here = ctx.location?.directory;
      const viewed = sessionID ?? activeSessionId(ctx) ?? readLive().sessionID;
      if (!here) {
        writeLive(emptyLive(viewed ?? "", cfgCache));
        return readLive();
      }
      const loaded = await loadStore(
        here,
        ctx.options as Record<string, unknown>,
      );
      if (!loaded) {
        writeLive(emptyLive(viewed ?? "", cfgCache));
        return readLive();
      }
      storeCache = loaded.store;
      cfgCache = loaded.cfg;
      const rows = await taskRows(loaded.store);
      const docKeys = viewed
        ? await docKeysForSession(loaded.store, viewed)
        : undefined;
      let doc = viewed ? await findSessionDoc(loaded.store, viewed) : undefined;
      if (!doc && viewed) {
        const child = rows.find((row) => row.session === viewed);
        if (child?.sessionKey)
          doc = await findSessionDoc(loaded.store, child.sessionKey);
      }
      const model = buildSidebarModel({
        rows,
        sessionID: viewed,
        doc,
        docKeys,
        sessionOnly: cfgCache.sidebarSessionOnly,
        sections: cfgCache.sidebarSections,
        keys: {
          keySidebarBoard: cfgCache.keySidebarBoard,
          keySidebarOpen: cfgCache.keySidebarOpen,
          keySidebarJump: cfgCache.keySidebarJump,
        },
      });
      const scoped =
        cfgCache.sidebarSessionOnly && viewed
          ? filterRowsBySession(rows, viewed, docKeys)
          : rows;
      const counts = await sidebarCounts(scoped);
      writeLive({
        rows,
        counts,
        model,
        missingHome: false,
        sessionID: viewed ?? "",
        taskTotal:
          doc?.tasks.length ||
          scoped.filter((row) => row.status !== "done").length,
        sections: cfgCache.sidebarSections,
        sessionOnly: cfgCache.sidebarSessionOnly,
      });
      return readLive();
    };

    const scheduleRefresh = (sessionID?: string) => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void refresh(sessionID);
      }, REFRESH_DEBOUNCE_MS);
    };

    const showStatus = async () => {
      const here = ctx.location?.directory;
      if (!here) {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: "No directory is open.",
          variant: "warning",
        });
        return;
      }
      const snapshot = await refresh(activeSessionId(ctx));
      if (snapshot.missingHome) {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: "No home repo was found from this directory.",
          variant: "warning",
        });
        return;
      }
      const strip = await remindIfNeeded(ctx, snapshot.rows, seenDecisions);
      ctx.ui.toast.show({
        title: "Chief of staff",
        message: strip,
        variant: needsDecision(snapshot.rows) ? "warning" : "info",
        duration: 5000,
      });
    };

    const watch = async () => {
      const snapshot = await refresh(activeSessionId(ctx));
      if (snapshot.missingHome) return;
      await remindIfNeeded(ctx, snapshot.rows, seenDecisions);
    };
    const data = ctx.data as
      | {
          on?: (type: string, cb: () => void) => () => void;
          listen?: (
            cb: (event: { details?: { type?: string } }) => void,
          ) => () => void;
        }
      | undefined;
    const stop =
      typeof data?.on === "function"
        ? data.on("session.idle", () => {
            void watch();
          })
        : typeof data?.listen === "function"
          ? data.listen(({ details }) => {
              if (
                details?.type === "session.idle" ||
                details?.type === "session.execution.succeeded"
              )
                void watch();
            })
          : undefined;
    if (typeof stop === "function") cleanups.push(stop);

    const openBoard = () => {
      const here = ctx.location?.directory;
      if (!here) {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: "No directory is open.",
          variant: "warning",
        });
        return;
      }
      void (async () => {
        const cfg = resolveConfig({ ...ctx.options });
        const found = await findHome(here, cfg);
        if (!found.home) {
          ctx.ui.toast.show({
            title: "Chief of staff",
            message: "No home repo was found from this directory.",
            variant: "warning",
          });
          return;
        }
        const stateDir = stateDirOf(cfg);
        const store = openStore(found.home, stateDir);
        storeCache = store;
        const activeSession = activeSessionId(ctx);
        const allRows = await taskRows(store);
        const docKeys = activeSession
          ? await docKeysForSession(store, activeSession)
          : undefined;
        const rows = filterRowsBySession(allRows, activeSession, docKeys);
        // Prefer filtering to this chief session when the TUI knows it and any bound tasks exist.
        const sessionFilter =
          activeSession &&
          rows.some((row) => row.sessionKey && docKeys?.has(row.sessionKey))
            ? activeSession
            : undefined;
        const strip = await remindIfNeeded(
          ctx,
          sessionFilter ? rows : allRows,
          seenDecisions,
        );
        if ((sessionFilter ? rows : allRows).length)
          ctx.ui.toast.show({
            title: "Chief of staff",
            message: sessionFilter ? `${strip} · session filter on` : strip,
            variant: needsDecision(sessionFilter ? rows : allRows)
              ? "warning"
              : "info",
            duration: 4000,
          });
        const renderBoard = await boardRender();
        const boardCfg = resolveConfig({ ...ctx.options });
        await presentBoard(
          ctx.ui.dialog as BoardDialog,
          store,
          async () => {
            ctx.ui.toast.show({
              title: "Chief of staff",
              message:
                "Run /chief-init in a chief session to install or update.",
              variant: "info",
            });
          },
          {
            renderBoard,
            sessionFilter,
            sessionDocKeys: docKeys,
            showSessionDoc: true,
            keys: {
              keyBoardLeft: boardCfg.keyBoardLeft,
              keyBoardRight: boardCfg.keyBoardRight,
              keyBoardUp: boardCfg.keyBoardUp,
              keyBoardDown: boardCfg.keyBoardDown,
              keyBoardOpen: boardCfg.keyBoardOpen,
              keyBoardInstall: boardCfg.keyBoardInstall,
              keyBoardDismiss: boardCfg.keyBoardDismiss,
            },
          },
        );
        scheduleRefresh(activeSession);
      })();
    };

    const openSlice = async (task: string) => {
      const snapshot = await refresh(activeSessionId(ctx));
      if (!storeCache) {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: "No home repo was found from this directory.",
          variant: "warning",
        });
        return;
      }
      const row = snapshot.rows.find((item) => item.task === task);
      const resolved = await resolveTaskDoc(storeCache, task, row?.sessionKey);
      const sessionDoc = row?.sessionKey
        ? await findSessionDoc(storeCache, row.sessionKey)
        : undefined;
      const heading =
        row?.title && row.title !== task ? `${task} — ${row.title}` : task;
      await ctx.ui.dialog.alert({
        title: heading,
        message: taskSliceScreen({
          task,
          text: resolved?.text,
          sessionTitle: sessionDoc?.title ?? snapshot.model.doc?.title,
          sessionPath: resolved?.path,
          ac: resolved?.entry?.ac,
        }),
      });
    };

    const jumpChild = (sessionID: string) => {
      if (ctx.ui.tabs?.enabled?.() && ctx.ui.tabs.focus(sessionID)) return;
      try {
        ctx.ui.router?.navigate?.({ type: "session", sessionID });
      } catch {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: `Child session ${sessionID}`,
          variant: "info",
          duration: 4000,
        });
      }
    };

    ctx.keymap.layer(() => {
      const boardBind = bindOf(cfgCache.keyBoard);
      return {
        mode: "global",
        commands: [
          {
            id: KEY_COMMANDS.board,
            title: "Chief of staff tasks",
            description:
              "Kanban board (optional this-session filter), then the task slice. Also available as /chief-board. Reads the working-state folder only.",
            ...(boardBind === false
              ? { bind: false as const }
              : { bind: boardBind }),
            palette: true,
            slash: { name: "chief-board", aliases: ["chief-tasks", "board"] },
            group: "Chief of staff",
            run: () => {
              openBoard();
            },
          },
          {
            id: KEY_COMMANDS.diff,
            title: "Chief of staff changes",
            description:
              "Every change across this session's task worktrees, grouped by repo and task. Also available as /chief-diff.",
            ...(bindOf(cfgCache.keyDiff) === false
              ? { bind: false as const }
              : { bind: bindOf(cfgCache.keyDiff) }),
            palette: true,
            slash: { name: "chief-diff", aliases: ["chief-changes"] },
            group: "Chief of staff",
            run: () => {
              if (
                ctx.ui.panel?.open?.("chief.changes", {
                  presentation: "fullscreen",
                }) === false
              )
                ctx.ui.toast.show({
                  title: "Chief of staff",
                  message: "Open a session to see its changes.",
                  variant: "warning",
                });
            },
          },
          {
            id: "chief.status",
            title: "Chief of staff status",
            description:
              "Show open task counts and needs-decision. Reads the working-state folder only.",
            palette: true,
            group: "Chief of staff",
            run: () => {
              void showStatus();
            },
          },
        ],
      };
    });

    if (typeof ctx.ui.slot === "function") {
      void (async () => {
        try {
          const view = await diffUi();
          cleanups.push(
            ctx.ui.slot({
              append: "session.panel",
              render: view.createChangesRender({
                load: loadChanges,
                keys: {
                  keyDiffUp: cfgCache.keyDiffUp,
                  keyDiffDown: cfgCache.keyDiffDown,
                  keyDiffScope: cfgCache.keyDiffScope,
                  keyDiffDone: cfgCache.keyDiffDone,
                  keyDiffRefresh: cfgCache.keyDiffRefresh,
                  keyDiffClose: cfgCache.keyDiffClose,
                },
              }),
            }),
          );
        } catch {
          // Node stub-host tests cannot load TSX.
        }
      })();
    }

    if (
      (cfgCache.sidebar || cfgCache.sidebarFooterStatus) &&
      typeof ctx.ui.slot === "function"
    ) {
      void (async () => {
        // OpenCode's host loads TSX; Node stub-host tests cannot, so skip slots there.
        let ui: Awaited<ReturnType<typeof sidebarUi>>;
        try {
          ui = await sidebarUi();
        } catch {
          return;
        }
        await refresh(activeSessionId(ctx));

        if (cfgCache.sidebarFooterStatus) {
          cleanups.push(
            ctx.ui.slot({
              append: "home.footer.status",
              render: () =>
                ui.createFooterStatusRender({
                  line: () => readLive().model.footer || readLive().model.strip,
                })(),
            }),
          );
        }

        if (cfgCache.sidebar) {
          cleanups.push(
            ctx.ui.slot({
              append: "sidebar.content",
              render: ({ sessionID }) => {
                scheduleRefresh(sessionID);
                return ui.createSidebarRender({
                  model: () => {
                    const live = readLive();
                    if (sessionID && live.sessionID === sessionID)
                      return live.model;
                    return buildSidebarModel({
                      rows: live.rows,
                      sessionID,
                      sessionOnly: live.sessionOnly,
                      sections: live.sections,
                      missingHome: live.missingHome,
                      keys: {
                        keySidebarBoard: cfgCache.keySidebarBoard,
                        keySidebarOpen: cfgCache.keySidebarOpen,
                        keySidebarJump: cfgCache.keySidebarJump,
                      },
                    });
                  },
                  taskTotal: () => readLive().taskTotal,
                  counts: () => readLive().counts,
                  keys: {
                    keySidebarUp: cfgCache.keySidebarUp,
                    keySidebarDown: cfgCache.keySidebarDown,
                    keySidebarOpen: cfgCache.keySidebarOpen,
                    keySidebarBoard: cfgCache.keySidebarBoard,
                    keySidebarJump: cfgCache.keySidebarJump,
                    keySidebarRefresh: cfgCache.keySidebarRefresh,
                  },
                  onOpenBoard: openBoard,
                  onOpenSlice: (task) => {
                    void openSlice(task);
                  },
                  onJumpChild: jumpChild,
                  onRefresh: () => scheduleRefresh(sessionID),
                })();
              },
            }),
          );
        }

        pollTimer = setInterval(
          () => scheduleRefresh(activeSessionId(ctx)),
          SIDEBAR_POLL_MS,
        );
        cleanups.push(() => {
          if (pollTimer) clearInterval(pollTimer);
        });
      })();
    }

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (pollTimer) clearInterval(pollTimer);
      for (const stopFn of cleanups) stopFn();
    };
  },
};

export default plugin;
