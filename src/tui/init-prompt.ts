import { readdir } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import { initAt, userConfigDir, writeWizardOptions, SCOPE_FORM, scopeOf, type ScopeChoice } from "../init/command.ts"
import { detectForInit } from "../init/permissions-write.ts"
import { formatInitPlan, planInit } from "../init/plan.ts"
import { emptyResult, type InitResult } from "../init/result.ts"
import { agentChoices, answersOf, detectionSummary } from "../init/wizard.ts"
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

async function choose(dialog: BoardDialog, title: string, current: string, options: { title: string; value: string; description?: string }[]) {
  return dialog.select({ title, current, options })
}

async function askText(dialog: BoardDialog, title: string, value: string) {
  if (!dialog.prompt) return value
  return dialog.prompt({ title, value })
}

function cancelled(stateDir: string | undefined): InitResult {
  return { ...emptyResult("skip", stateDir), notes: ["Nothing was written. The install was cancelled."] }
}

// Palette shortcut. Same choices as the slash wizard, with dialogs instead of session forms.
// pr-creator is a yes or no, because dialog.select returns one value.
export async function installFromPrompt(here: string, cfg: Config, dialog: BoardDialog, setDefault: () => Promise<void> = tuiSetDefault) {
  const found = await findHome(here, cfg)
  const stateDir = found.home ? await resolveStateDir(found.home, cfg) : undefined
  const store = found.home && stateDir ? openStore(found.home, stateDir) : undefined
  const resolved = stateDir ? { ...cfg, stateDir } : cfg
  const detection = await detectForInit(here, store?.home, resolved)
  await dialog.alert({ title: "Detected project", message: detectionSummary(detection) })

  const ecosystem = await choose(dialog, "Confirm the detected project", detection.status === "found" ? "accept" : "strict", [
    { title: "Accept the detected project", value: "accept" },
    { title: "Treat the project as strict", value: "strict" },
    { title: "Add commands", value: "edit" },
  ])
  if (ecosystem === undefined) return cancelled(stateDir)
  let commands = ""
  if (ecosystem === "edit") {
    const extra = await askText(dialog, "Extra allowed commands", "")
    if (extra === undefined) return cancelled(stateDir)
    commands = extra
  }
  const permissions = await choose(dialog, "Permission rules", "keep", [
    { title: "Accept the proposal", value: "accept" },
    { title: "Accept the strict default", value: "strict" },
    { title: "Keep current permissions", value: "keep" },
  ])
  if (permissions === undefined) return cancelled(stateDir)
  let showRules = false
  if (dialog.confirm) {
    const shown = await dialog.confirm({
      title: "Show permission rules?",
      message: "Include the per-role rule list in the preview.",
      label: { confirm: "Show rules", cancel: "Skip" },
    })
    if (shown === undefined) return cancelled(stateDir)
    showRules = shown === true
  }
  const scope = await askScope(dialog)
  if (scope === "cancel") return cancelled(stateDir)
  const mode = await choose(dialog, "Re-run mode", "skip", [
    { title: "skip", value: "skip", description: "Create only what is missing." },
    { title: "merge", value: "merge", description: "Add missing sections, keys, and frontmatter." },
    { title: "overwrite", value: "overwrite", description: "Replace agent files and templates after a .bak copy." },
  ])
  if (mode === undefined) return cancelled(stateDir)
  const agents = agentChoices(resolved).filter((id) => id !== "pr-creator")
  if (resolved.prCreator !== false) {
    const keepCreator = dialog.confirm
      ? await dialog.confirm({ title: "Write pr-creator?", message: "Write the pr-creator agent file.", label: { confirm: "Write", cancel: "Leave unwritten" } })
      : true
    if (keepCreator === undefined) return cancelled(stateDir)
    if (keepCreator) agents.push("pr-creator")
  }
  const profile = await choose(dialog, "Model profile", "keep", [
    { title: "Leave the profile unchanged", value: "keep" },
    { title: "economy", value: "economy" },
    { title: "balanced", value: "balanced" },
    { title: "careful", value: "careful" },
  ])
  if (profile === undefined) return cancelled(stateDir)
  const areaRoot = resolved.areaRoot ?? "areas"
  const names = store ? await readdir(path.join(store.home, areaRoot)).catch(() => [] as string[]) : []
  const areasExist = names.some((name) => name.endsWith(".md") && !name.startsWith("_"))
  const area = await choose(dialog, "Areas", areasExist ? "keep" : "sample", [
    { title: "Write the sample area", value: "sample" },
    { title: "Keep existing areas", value: "keep" },
    { title: "Name one area", value: "name" },
  ])
  if (area === undefined) return cancelled(stateDir)
  let areaName = ""
  let repoName = ""
  let clonePath = ""
  let cloneUrl = ""
  if (area === "name") {
    const named = await askText(dialog, "Area name", "")
    const repo = await askText(dialog, "Repo name", "")
    const clone = await askText(dialog, "Clone path", "")
    const url = await askText(dialog, "Clone URL", "")
    if (named === undefined || repo === undefined || clone === undefined || url === undefined) return cancelled(stateDir)
    areaName = named
    repoName = repo
    clonePath = clone
    cloneUrl = url
  }
  const reposDefault = typeof resolved.subRepoRoot === "string" && resolved.subRepoRoot ? resolved.subRepoRoot : "repos"
  const worktreeDefault = resolved.worktreePath || "{repo}.wt/{task}"
  const repos = await askText(dialog, "Clone folder", reposDefault)
  const worktree = await askText(dialog, "Worktree path", worktreeDefault)
  if (repos === undefined || worktree === undefined) return cancelled(stateDir)

  const draft = answersOf(
    { ecosystem, commands, permissions, showRules },
    { scope, mode, agents, profile, area, areaName, repoName, clonePath, cloneUrl, repos, worktree },
    { confirm: "write" },
    resolved,
    "skip",
  )
  const plan = await planInit({
    here,
    home: store?.home,
    store,
    cfg: resolved,
    mode: draft.mode,
    scope: draft.scope,
    permissions: draft.permissions,
    agents: draft.agents,
    area: draft.area,
    namedArea: draft.area === "name" ? draft.areaName : undefined,
    extraCommands: draft.ecosystem === "edit" ? draft.extraCommands : undefined,
  })
  const preview = draft.showRules ? `${plan.proposal}\n${formatInitPlan(plan)}` : formatInitPlan(plan)
  await dialog.alert({ title: "Install plan", message: preview })
  const changesExisting = plan.updated.length > 0 || plan.backedUp.length > 0
  const write = dialog.confirm
    ? await dialog.confirm({
        title: "Write this install?",
        message: changesExisting
          ? "This plan updates or backs up existing files. Cancel leaves them unchanged."
          : "Write the files in the preview.",
        label: { confirm: "Write", cancel: "Write nothing" },
      })
    : (await choose(dialog, "Write this install?", changesExisting ? "skip-write" : "write", [
        { title: "Write the plan", value: "write" },
        { title: "Write nothing", value: "skip-write" },
      ])) === "write"
  if (write !== true) return cancelled(stateDir)

  const result = await initAt(here, store, resolved, setDefault, async () => draft.scope, "tui", draft.mode, {
    modeExplicit: draft.mode !== "skip",
    permissions: draft.permissions,
    scopeChoice: draft.scope,
    agents: draft.agents,
    area: draft.area,
    namedArea: draft.area === "name"
      ? { name: draft.areaName, repo: draft.repoName, path: draft.clonePath, clone: draft.cloneUrl }
      : undefined,
    skipDetectNotice: true,
    extraCommands: draft.ecosystem === "edit" ? draft.extraCommands : undefined,
  })
  const optionsRoot = draft.scope === "global" ? userConfigDir() : here
  await writeWizardOptions(optionsRoot, draft, result)
  if (draft.permissions === "keep") result.notes.unshift("Keeping the current permission rules.")
  return result
}
