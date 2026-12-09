import type { Plugin } from "@opencode/plugin/tui"
import { installFromPrompt, needsDecision, presentBoard, statusStrip, taskRows, type BoardDialog } from "./board.ts"
import { PACKAGE, resolveConfig } from "./config.ts"
import { formatInit } from "./init.ts"
import { findHome, openStore, resolveStateDir } from "./state.ts"

// Opens the task panel. Also in the command palette as "Chief of staff tasks".
export const TASK_PANEL_KEY = "ctrl+shift+b"

async function loadRows(here: string, options: Record<string, unknown> | undefined) {
  const cfg = resolveConfig({ ...options })
  const found = await findHome(here, cfg)
  if (!found.home) return undefined
  const stateDir = await resolveStateDir(found.home, cfg)
  const store = openStore(found.home, stateDir)
  return { store, rows: await taskRows(store) }
}

async function remindIfNeeded(
  ctx: {
    ui: { toast: { show(options: { title?: string; message: string; variant?: "info" | "warning" | "success" | "error"; duration?: number }): void } }
    attention?: { notify(options: { title: string; message: string; notification?: { when: "blurred" | "always" | "focused" }; sound?: { name: string; when?: "blurred" | "always" | "focused" } }): Promise<unknown> }
  },
  rows: Awaited<ReturnType<typeof taskRows>>,
  seen: Set<string>,
) {
  const strip = statusStrip(rows)
  const deciding = rows.filter((row) => row.status === "needs-decision")
  for (const row of deciding) {
    if (seen.has(row.task)) continue
    seen.add(row.task)
    ctx.ui.toast.show({
      title: "Chief of staff",
      message: `${row.task} needs a decision`,
      variant: "warning",
      duration: 6000,
    })
    await ctx.attention?.notify({
      title: "Chief of staff",
      message: `${row.task} needs a decision`,
      notification: { when: "blurred" },
      sound: { name: "question", when: "blurred" },
    })
  }
  // Drop closed / resolved tasks from the seen set so a later reopen notifies again.
  for (const id of [...seen]) {
    if (!deciding.some((row) => row.task === id)) seen.delete(id)
  }
  return strip
}

// OpenCode loads this file from the package export "./tui". It reads the resolved state folder and draws it.
// It does not route delegations or write briefs. /chief-init stays the server command in src/index.ts.
// A Solid footer slot for the strip lands with the kanban board (needs JSX); until then the strip is a
// palette command, a toast on board open, and attention when a task hits needs-decision.
const plugin: Plugin.Definition = {
  id: PACKAGE.name,
  setup(ctx) {
    const seenDecisions = new Set<string>()
    const install = async () => {
      const here = ctx.location?.directory
      if (!here) {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: "No directory is open, so nothing was written.",
          variant: "warning",
        })
        return
      }
      const result = await installFromPrompt(here, resolveConfig({ ...ctx.options }), ctx.ui.dialog as BoardDialog)
      ctx.ui.toast.show({ title: "Chief of staff", message: formatInit(result), variant: "info", duration: 8000 })
    }

    const showStatus = async () => {
      const here = ctx.location?.directory
      if (!here) {
        ctx.ui.toast.show({ title: "Chief of staff", message: "No directory is open.", variant: "warning" })
        return
      }
      const loaded = await loadRows(here, ctx.options as Record<string, unknown>)
      if (!loaded) {
        ctx.ui.toast.show({
          title: "Chief of staff",
          message: "No home repo was found from this directory.",
          variant: "warning",
        })
        return
      }
      const strip = await remindIfNeeded(ctx, loaded.rows, seenDecisions)
      ctx.ui.toast.show({
        title: "Chief of staff",
        message: strip,
        variant: needsDecision(loaded.rows) ? "warning" : "info",
        duration: 5000,
      })
    }

    // On child finish, only raise attention for newly seen needs-decision rows (no spam toast).
    const watch = async () => {
      const here = ctx.location?.directory
      if (!here) return
      const loaded = await loadRows(here, ctx.options as Record<string, unknown>)
      if (!loaded) return
      await remindIfNeeded(ctx, loaded.rows, seenDecisions)
    }
    const data = ctx.data as
      | {
          on?: (type: string, cb: () => void) => () => void
          listen?: (cb: (event: { details?: { type?: string } }) => void) => () => void
        }
      | undefined
    const stop =
      typeof data?.on === "function"
        ? data.on("session.idle", () => {
            void watch()
          })
        : typeof data?.listen === "function"
          ? data.listen(({ details }) => {
              if (details?.type === "session.idle" || details?.type === "session.execution.succeeded") void watch()
            })
          : undefined

    ctx.keymap.layer(() => ({
      commands: [
        {
          id: "chief.board",
          title: "Chief of staff tasks",
          description: "Task list, then the brief. Reads the working-state folder only.",
          bind: TASK_PANEL_KEY,
          palette: true,
          group: "Chief of staff",
          run: () => {
            const here = ctx.location?.directory
            if (!here) return
            void (async () => {
              const cfg = resolveConfig({ ...ctx.options })
              const found = await findHome(here, cfg)
              if (!found.home) {
                ctx.ui.toast.show({
                  title: "Chief of staff",
                  message: "No home repo was found from this directory.",
                  variant: "warning",
                })
                return
              }
              const stateDir = await resolveStateDir(found.home, cfg)
              const store = openStore(found.home, stateDir)
              const rows = await taskRows(store)
              const strip = await remindIfNeeded(ctx, rows, seenDecisions)
              if (rows.length) ctx.ui.toast.show({ title: "Chief of staff", message: strip, variant: needsDecision(rows) ? "warning" : "info", duration: 4000 })
              await presentBoard(ctx.ui.dialog as BoardDialog, store, install)
            })()
          },
        },
        {
          id: "chief.status",
          title: "Chief of staff status",
          description: "Show open task counts and needs-decision. Reads the working-state folder only.",
          palette: true,
          group: "Chief of staff",
          run: () => {
            void showStatus()
          },
        },
        {
          id: "chief.init",
          title: "Install chief of staff",
          description: "Ask whether default_agent, AGENTS.md and the agent files are local or global. /chief-init does the same.",
          palette: true,
          group: "Chief of staff",
          run: () => {
            void install()
          },
        },
      ],
    }))

    return () => {
      if (typeof stop === "function") stop()
    }
  },
}

export default plugin
