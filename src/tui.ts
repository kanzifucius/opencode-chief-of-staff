import type { Plugin } from "@opencode/plugin/tui"
import { installFromPrompt, presentBoard, type BoardDialog } from "./board.ts"
import { PACKAGE, resolveConfig } from "./config.ts"
import { formatInit } from "./init.ts"
import { findHome, openStore, resolveStateDir } from "./state.ts"

// Opens the task panel. Also in the command palette as "Chief of staff tasks".
export const TASK_PANEL_KEY = "ctrl+shift+b"

// OpenCode loads this file from the package export "./tui". It reads the resolved state folder and draws it.
// It does not route delegations or write briefs. /chief-init stays the server command in src/index.ts.
const plugin: Plugin.Definition = {
  id: PACKAGE.name,
  setup(ctx) {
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
              await presentBoard(ctx.ui.dialog as BoardDialog, openStore(found.home, stateDir), install)
            })()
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
  },
}

export default plugin
