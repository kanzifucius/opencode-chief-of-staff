import type { Config } from "../config/resolve.ts"
import { initAt, SCOPE_FORM, scopeOf, type ScopeChoice } from "../init/command.ts"
import { findHome, openStore, resolveStateDir } from "../store/paths.ts"
import type { BoardDialog } from "./board.ts"

// The same local-or-global question as /chief-init. Confirming, or leaving the default, stays local.
export async function askScope(dialog: BoardDialog): Promise<ScopeChoice> {
  const choice = await dialog.select({
    title: SCOPE_FORM.title,
    current: SCOPE_FORM.field.default,
    options: SCOPE_FORM.field.options.map((option) => ({
      title: option.label,
      value: option.value,
      description: option.description,
    })),
  })
  if (choice === undefined) return "cancel"
  return scopeOf(choice)
}

// The TUI cannot switch the live default agent. The config file still records it.
export async function tuiSetDefault(): Promise<void> {
  throw new Error("start a new session to use chief")
}

export async function installFromPrompt(here: string, cfg: Config, dialog: BoardDialog, setDefault: () => Promise<void> = tuiSetDefault) {
  const found = await findHome(here, cfg)
  const stateDir = found.home ? await resolveStateDir(found.home, cfg) : undefined
  const store = found.home && stateDir ? openStore(found.home, stateDir) : undefined
  const resolved = stateDir ? { ...cfg, stateDir } : cfg
  return initAt(here, store, resolved, setDefault, () => askScope(dialog), "tui", "skip", {
    askPermissions: async () => {
      const choice = await dialog.select({
        title: "Write the proposed agent permissions?",
        current: "keep",
        options: [
          { title: "Accept the proposal", value: "accept" },
          { title: "Accept the strict default", value: "strict" },
          { title: "Keep current permissions", value: "keep" },
        ],
      })
      if (choice === undefined) return "cancel"
      if (choice === "accept" || choice === "strict" || choice === "keep") return choice
      return "keep"
    },
  })
}
