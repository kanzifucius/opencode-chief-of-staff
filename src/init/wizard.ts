import type { Config } from "../config/resolve.ts"
import { profileModelRef, switchableProfiles } from "../routing/profiles.ts"
import type { FormDef } from "../tools/forms.ts"
import type { ProjectDetection } from "../detect/project.ts"
import type { InitMode } from "./result.ts"
import type { PermissionChoice } from "./permissions-write.ts"

export const PROJECT_FORM_TITLE = "Confirm the detected project"
export const INSTALL_FORM_TITLE = "Where and what to install"
export const CONFIRM_FORM_TITLE = "Write this install?"

export type EcosystemChoice = "accept" | "strict" | "edit"
export type AreaChoice = "sample" | "keep" | "name"
export type ProfileChoice = string

export type WizardAnswers = {
  ecosystem: EcosystemChoice
  extraCommands: string[]
  permissions: PermissionChoice
  showRules: boolean
  scope: "local" | "global"
  mode: InitMode
  agents: string[]
  profile: ProfileChoice
  area: AreaChoice
  areaName: string
  repoName: string
  clonePath: string
  cloneUrl: string
  repos: string
  worktree: string
  confirm: "write" | "skip-write"
}

export function agentChoices(cfg: Config | undefined) {
  const ids = ["chief", "scout", "worker", "reviewer"]
  if (cfg?.prCreator !== false) ids.push("pr-creator")
  return ids
}

export function projectForm(detection: ProjectDetection): FormDef {
  const found = detection.status === "found"
  return {
    title: PROJECT_FORM_TITLE,
    fields: [
      {
        key: "ecosystem",
        type: "string",
        title: "Detected project",
        description: `${detection.reason} Ecosystems: ${detection.ecosystems.join(", ") || "none"}. Commands: ${[...detection.commands.build, ...detection.commands.test, ...detection.commands.lint].join(", ") || "none"}.`,
        default: found ? "accept" : "strict",
        options: [
          { value: "accept", label: "Accept the detected project", description: "Use the detected ecosystems and commands." },
          { value: "strict", label: "Treat the project as strict", description: "Grant no project commands." },
          { value: "edit", label: "Add commands", description: "Accept the detection and add commands, one per line." },
        ],
      },
      {
        key: "commands",
        type: "string",
        title: "Extra allowed commands",
        description: "One command per line. Used only when you choose to add commands.",
        default: "",
        when: [{ key: "ecosystem", op: "eq", value: "edit" }],
      },
      {
        key: "permissions",
        type: "string",
        title: "Permission rules",
        description: "Keep leaves current rules. Accept and strict write the proposal that matches the project choice above.",
        default: "keep",
        options: [
          { value: "accept", label: "Accept the proposal", description: "Write the detected rules." },
          { value: "strict", label: "Accept the strict default", description: "Write the strict rules, with no project commands." },
          { value: "keep", label: "Keep current permissions", description: "Leave permission rules as they are." },
        ],
      },
      {
        key: "showRules",
        type: "boolean",
        title: "Show the per-role rules in the preview",
        default: false,
      },
    ],
  }
}

export function installForm(cfg: Config | undefined, mode: InitMode, areasExist: boolean): FormDef {
  const profiles = cfg ? switchableProfiles(cfg) : ["economy", "balanced", "careful"]
  const profileOptions = [
    ...profiles.map((name) => {
      const profile = cfg?.profiles[name]
      const models = profile
        ? `chief ${profileModelRef(profile, "chief")}, scout ${profileModelRef(profile, "scout")}, worker ${profileModelRef(profile, "worker")}, reviewer ${profileModelRef(profile, "reviewer")}`
        : name
      return { value: name, label: name, description: models }
    }),
    { value: "keep", label: "Leave the profile unchanged", description: "Do not write models.profile." },
  ]
  const agents = agentChoices(cfg)
  return {
    title: INSTALL_FORM_TITLE,
    fields: [
      {
        key: "scope",
        type: "string",
        title: "Where should default_agent and AGENTS.md be written?",
        description: "Confirm, or leave this as local, to write only in this repo. Workflow flags grill, spec, seams, reviewAxes, frontier, bugLoop, prototype, and close.retro stay on unless the config sets them to false.",
        default: "local",
        options: [
          { value: "local", label: "This repo", description: "This repo's config, AGENTS.md, and .opencode/agents/." },
          { value: "global", label: "OpenCode user config", description: "Your OpenCode user config and agents/ there." },
        ],
      },
      {
        key: "mode",
        type: "string",
        title: "Re-run mode",
        description: "skip creates only what is missing. merge adds missing keys and frontmatter. overwrite replaces agent files and templates after a .bak copy. Wiki, areas, and briefs stay.",
        default: mode,
        options: [
          { value: "skip", label: "skip", description: "Create only what is missing." },
          { value: "merge", label: "merge", description: "Add missing sections, keys, and frontmatter." },
          { value: "overwrite", label: "overwrite", description: "Replace agent files and templates after a .bak copy." },
        ],
      },
      {
        key: "agents",
        type: "multiselect",
        title: "Agent files",
        description: "Chief stays installed. Unticking pr-creator leaves that agent file unwritten.",
        options: agents.map((id) => ({ value: id, label: id })),
        default: agents,
        minItems: 1,
      },
      {
        key: "profile",
        type: "string",
        title: "Model profile",
        description: "Written only when models.profile is absent. Custom model ids stay in config.",
        default: "keep",
        options: profileOptions,
      },
      {
        key: "area",
        type: "string",
        title: "Areas",
        description: areasExist ? "Area files already exist. Keep them." : "Write the sample area, keep areas empty, or name one area.",
        default: areasExist ? "keep" : "sample",
        options: [
          { value: "sample", label: "Write the sample area", description: "Create the sample area when no area file exists." },
          { value: "keep", label: "Keep existing areas", description: "Do not write a sample area." },
          { value: "name", label: "Name one area", description: "Write one area file with a repo path and clone URL." },
        ],
      },
      {
        key: "areaName",
        type: "string",
        title: "Area name",
        default: "",
        when: [{ key: "area", op: "eq", value: "name" }],
      },
      {
        key: "repoName",
        type: "string",
        title: "Repo name",
        default: "",
        when: [{ key: "area", op: "eq", value: "name" }],
      },
      {
        key: "clonePath",
        type: "string",
        title: "Clone path",
        default: "",
        when: [{ key: "area", op: "eq", value: "name" }],
      },
      {
        key: "cloneUrl",
        type: "string",
        title: "Clone URL",
        default: "",
        when: [{ key: "area", op: "eq", value: "name" }],
      },
      {
        key: "repos",
        type: "string",
        title: "Clone folder",
        description: "Written only when paths.repos is absent.",
        default: "repos",
      },
      {
        key: "worktree",
        type: "string",
        title: "Worktree path",
        description: "Written only when paths.worktree is absent.",
        default: "{repo}.wt/{task}",
      },
    ],
  }
}

export function confirmForm(changesExisting: boolean): FormDef {
  return {
    title: CONFIRM_FORM_TITLE,
    fields: [
      {
        key: "confirm",
        type: "string",
        title: "Write the plan?",
        description: changesExisting
          ? "This plan updates or backs up existing files. The default leaves them unchanged."
          : "Write the files in the preview.",
        default: changesExisting ? "skip-write" : "write",
        options: [
          { value: "write", label: "Write the plan", description: "Create and update the files in the preview." },
          { value: "skip-write", label: "Write nothing", description: "Leave the disk unchanged." },
        ],
      },
    ],
  }
}

function text(value: unknown, fallback: string) {
  const raw = String(value ?? "").trim()
  return raw || fallback
}

export function answersOf(
  project: Record<string, unknown>,
  install: Record<string, unknown>,
  confirm: Record<string, unknown>,
  cfg: Config | undefined,
  mode: InitMode,
): WizardAnswers {
  const ecosystemRaw = text(project.ecosystem, "accept")
  const ecosystem: EcosystemChoice = ecosystemRaw === "strict" || ecosystemRaw === "edit" ? ecosystemRaw : "accept"
  const permissionsRaw = text(project.permissions, "keep")
  const permissions: PermissionChoice =
    permissionsRaw === "accept" || permissionsRaw === "strict" || permissionsRaw === "keep" ? permissionsRaw : "keep"
  const scopeRaw = text(install.scope, "local").toLowerCase()
  const scope = scopeRaw === "global" || scopeRaw === "user" ? "global" : "local"
  const modeRaw = text(install.mode, mode)
  const chosenMode: InitMode = modeRaw === "merge" || modeRaw === "overwrite" || modeRaw === "skip" ? modeRaw : mode
  const allowed = new Set(agentChoices(cfg))
  const picked = Array.isArray(install.agents) ? install.agents.map((item) => String(item)) : agentChoices(cfg)
  const agents = picked.filter((id) => allowed.has(id))
  if (!agents.includes("chief")) agents.unshift("chief")
  const areaRaw = text(install.area, "sample")
  const area: AreaChoice = areaRaw === "keep" || areaRaw === "name" ? areaRaw : "sample"
  const confirmRaw = text(confirm.confirm, "write")
  return {
    ecosystem,
    extraCommands: text(project.commands, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    permissions: ecosystem === "strict" && permissions === "accept" ? "strict" : permissions,
    showRules: project.showRules === true,
    scope,
    mode: chosenMode,
    agents,
    profile: text(install.profile, "keep"),
    area,
    areaName: text(install.areaName, ""),
    repoName: text(install.repoName, ""),
    clonePath: text(install.clonePath, ""),
    cloneUrl: text(install.cloneUrl, ""),
    repos: text(install.repos, "repos"),
    worktree: text(install.worktree, "{repo}.wt/{task}"),
    confirm: confirmRaw === "skip-write" ? "skip-write" : "write",
  }
}

function markerSummary(markers: readonly string[]) {
  if (!markers.length) return "none"
  const names = [...new Set(markers.map((marker) => marker.split(/[/\\]/).pop() || marker))]
  return `${markers.length} (${names.join(", ")})`
}

export function detectionSummary(detection: ProjectDetection) {
  const commands = [...detection.commands.build, ...detection.commands.test, ...detection.commands.lint]
  const commandText = commands.length > 12 ? `${commands.length} commands` : commands.join(", ") || "none"
  const lines = [
    `Detected ${detection.status}. Ecosystems: ${detection.ecosystems.join(", ") || "none"}.`,
    `Markers: ${markerSummary(detection.markers)}.`,
    `Commands: ${commandText}.`,
  ]
  if (detection.status !== "found") lines.push("Project commands stay off unless you add rules later.")
  return lines.join(" ")
}
