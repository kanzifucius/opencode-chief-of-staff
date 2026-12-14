// Permission proposal, flags, diff and config write for /chief-init.
// Skeleton writes stay in init.ts. This file does not change registered agent rules.
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { agentFile, type AgentSpec, type Rule } from "../agents/prompts.ts"
import { loadAreas } from "../tools/areas.ts"
import type { Config } from "../config/resolve.ts"
import { detectProject, type ProjectDetection } from "../detect/project.ts"
import { rolePermissions, type PermissionRole, type RolePermissionSet } from "../agents/permissions.ts"

type InitMode = "skip" | "merge" | "overwrite"

export type PermissionChoice = "accept" | "strict" | "keep"

export type InitRequest = {
  mode?: InitMode
  modeExplicit: boolean
  dryRun: boolean
  scope?: "local" | "global"
  permissions?: PermissionChoice
  yes: boolean
  noAsk: boolean
  ask: boolean
  ecosystem?: "accept" | "strict"
  agents?: string[]
  profile?: string
  area?: "sample" | "keep" | "name"
  namedArea?: { name: string; repo: string; path: string; clone: string }
  repos?: string
  worktree?: string
  error?: string
}

export const PERMISSION_FORM = {
  title: "Write the proposed agent permissions?",
  field: {
    key: "permissions",
    type: "string" as const,
    title: "Permission rules",
    description: "Accept writes the proposal. Strict writes the strict default. Keep leaves current permission rules.",
    default: "keep",
    options: [
      { value: "accept", label: "Accept the proposal", description: "Write the detected rules." },
      { value: "strict", label: "Accept the strict default", description: "Write the strict rules, with no project commands." },
      { value: "keep", label: "Keep current permissions", description: "Leave permission rules as they are." },
    ],
  },
}

const FLAGS = new Set(["--dry-run", "--yes", "--no-ask", "--ask", "--scope", "--permissions", "--mode", "--ecosystem", "--agents", "--profile", "--area", "--repos", "--worktree"])
const KNOWN_AGENTS = new Set(["chief", "scout", "worker", "reviewer", "pr-creator"])

function flagValue(tokens: string[], index: number, lower: string, name: string) {
  if (lower.startsWith(`${name}=`)) return { value: tokens[index]!.slice(name.length + 1), next: index }
  return { value: tokens[index + 1] ?? "", next: index + 1 }
}

export function parseInitRequest(text: unknown): InitRequest {
  const raw = String(text ?? "").trim()
  const tokens = raw ? raw.split(/\s+/).filter(Boolean) : []
  const request: InitRequest = { modeExplicit: false, dryRun: false, yes: false, noAsk: false, ask: false }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ""
    const lower = token.toLowerCase()
    if (lower === "--dry-run") {
      request.dryRun = true
      continue
    }
    if (lower === "--yes") {
      request.yes = true
      continue
    }
    if (lower === "--no-ask") {
      request.noAsk = true
      continue
    }
    if (lower === "--ask") {
      request.ask = true
      continue
    }
    if (lower === "--ecosystem" || lower.startsWith("--ecosystem=")) {
      const read = flagValue(tokens, index, lower, "--ecosystem")
      index = read.next
      const value = read.value.toLowerCase()
      if (value !== "accept" && value !== "strict")
        return { ...request, error: `Unknown --ecosystem "${value}". Use accept or strict.` }
      request.ecosystem = value
      continue
    }
    if (lower === "--agents" || lower.startsWith("--agents=")) {
      const read = flagValue(tokens, index, lower, "--agents")
      index = read.next
      const agents = read.value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)
      const unknown = agents.find((id) => !KNOWN_AGENTS.has(id))
      if (!agents.length || unknown) return { ...request, error: `Unknown --agents "${read.value}". Use chief, scout, worker, reviewer, and pr-creator.` }
      if (!agents.includes("chief")) agents.unshift("chief")
      request.agents = [...new Set(agents)]
      continue
    }
    if (lower === "--profile" || lower.startsWith("--profile=")) {
      const read = flagValue(tokens, index, lower, "--profile")
      index = read.next
      if (!read.value) return { ...request, error: "Unknown --profile. Use a profile name or keep." }
      request.profile = read.value
      continue
    }
    if (lower === "--area" || lower.startsWith("--area=")) {
      const read = flagValue(tokens, index, lower, "--area")
      index = read.next
      const value = read.value
      if (value === "sample" || value === "keep") {
        request.area = value
        continue
      }
      if (value.startsWith("name:")) {
        const parts = value.slice("name:".length).split(":")
        const name = parts[0] ?? ""
        const repo = parts[1] ?? name
        const areaPath = parts[2] ?? (repo ? `repos/${repo}` : "")
        const clone = parts.slice(3).join(":")
        if (!name) return { ...request, error: `Unknown --area "${value}". Use sample, keep, or name:repo:path:url.` }
        request.area = "name"
        request.namedArea = { name, repo, path: areaPath, clone }
        continue
      }
      return { ...request, error: `Unknown --area "${value}". Use sample, keep, or name:repo:path:url.` }
    }
    if (lower === "--repos" || lower.startsWith("--repos=")) {
      const read = flagValue(tokens, index, lower, "--repos")
      index = read.next
      if (!read.value) return { ...request, error: "Unknown --repos. Pass the clone folder." }
      request.repos = read.value
      continue
    }
    if (lower === "--worktree" || lower.startsWith("--worktree=")) {
      const read = flagValue(tokens, index, lower, "--worktree")
      index = read.next
      if (!read.value) return { ...request, error: "Unknown --worktree. Pass the worktree path template." }
      request.worktree = read.value
      continue
    }
    if (lower === "--scope" || lower.startsWith("--scope=")) {
      const value = lower.startsWith("--scope=") ? lower.slice("--scope=".length) : (tokens[index + 1] ?? "").toLowerCase()
      if (!lower.startsWith("--scope=")) index += 1
      if (value !== "local" && value !== "global") return { ...request, error: `Unknown --scope "${value}". Use local or global.` }
      request.scope = value
      continue
    }
    if (lower === "--permissions" || lower.startsWith("--permissions=")) {
      const value = lower.startsWith("--permissions=") ? lower.slice("--permissions=".length) : (tokens[index + 1] ?? "").toLowerCase()
      if (!lower.startsWith("--permissions=")) index += 1
      if (value !== "accept" && value !== "strict" && value !== "keep")
        return { ...request, error: `Unknown --permissions "${value}". Use accept, strict, or keep.` }
      request.permissions = value
      continue
    }
    if (lower === "--mode" || lower.startsWith("--mode=") || lower.startsWith("mode=")) {
      const value = lower.includes("=") ? lower.slice(lower.indexOf("=") + 1) : (tokens[index + 1] ?? "").toLowerCase()
      if (!lower.includes("=")) index += 1
      if (value !== "skip" && value !== "merge" && value !== "overwrite")
        return { ...request, error: `Unknown /chief-init mode "${value}". Use skip, merge, or overwrite.` }
      request.mode = value
      request.modeExplicit = true
      continue
    }
    if (lower === "skip" || lower === "merge" || lower === "overwrite") {
      request.mode = lower
      request.modeExplicit = true
      continue
    }
    if (lower.startsWith("-") || FLAGS.has(lower)) return { ...request, error: `Unknown /chief-init flag "${token}".` }
    return {
      ...request,
      error: `Unknown /chief-init mode "${token}". Use skip, merge, or overwrite.\nRe-run modes (pass as the command argument):\n  /chief-init skip — leave existing files as they are; create only what is missing (safe default).\n  /chief-init merge — add missing sections, keys, lines and agent frontmatter fields; never rewrite user edits.\n  /chief-init overwrite — replace agent files and templates with the latest versions after writing a \`.bak\` copy; never touches wiki, areas or briefs.`,
    }
  }
  if (request.yes && !request.permissions) request.permissions = "accept"
  if (request.yes && !request.scope) request.scope = "local"
  return request
}

export function permissionChoiceOf(value: unknown): PermissionChoice | "cancel" {
  const text = String(value ?? "").trim().toLowerCase()
  if (text === "accept" || text === "strict" || text === "keep") return text
  return "keep"
}

function rootsOf(cfg: Config | undefined) {
  const raw = cfg?.subRepoRoot ?? "repos"
  return (Array.isArray(raw) ? raw : [raw]).map((item) => item.replace(/\\/g, "/").replace(/\/$/, "")).filter(Boolean)
}

export async function detectForInit(here: string, home: string | undefined, cfg: Config | undefined) {
  const skipDirNames = rootsOf(cfg).map((root) => path.basename(root))
  const clonePaths: string[] = []
  if (home && cfg && cfg.areas !== false) {
    const loaded = await loadAreas(cfg, home)
    for (const area of loaded.areas) {
      for (const repo of area.repos) {
        if (repo.path) clonePaths.push(path.resolve(home, repo.path))
      }
    }
  }
  return detectProject(here, { skipDirNames, clonePaths })
}

function markerSummary(markers: readonly string[]) {
  if (!markers.length) return "none"
  const names = [...new Set(markers.map((marker) => path.basename(marker)))]
  return `${markers.length} (${names.join(", ")})`
}

export function proposalText(detection: ProjectDetection, roles: RolePermissionSet) {
  const lines = [
    `Permission proposal: ${detection.reason}`,
    `Ecosystems: ${detection.ecosystems.join(", ") || "none"}.`,
    `Markers: ${markerSummary(detection.markers)}.`,
    `Build: ${detection.commands.build.join(", ") || "none"}.`,
    `Test: ${detection.commands.test.join(", ") || "none"}.`,
    `Lint: ${detection.commands.lint.join(", ") || "none"}.`,
    `Install commands, not granted: ${detection.install.join(", ") || "none"}.`,
  ]
  if (detection.unclassified.length) lines.push(`Unclassified, ask if accepted: ${detection.unclassified.join("; ")}.`)
  if (detection.skippedClones.length) lines.push(`Missing clones skipped: ${detection.skippedClones.join(", ")}.`)
  if (detection.capped) lines.push("The directory walk stopped at the cap.")
  if (detection.ecosystems.includes("rust") && !detection.commands.lint.includes("cargo clippy"))
    lines.push("Clippy was not detected, so cargo clippy is not allowed.")
  if (detection.status !== "found") lines.push("The worker can edit and commit. Every project command stays denied until you add rules.")
  for (const role of Object.keys(roles) as PermissionRole[]) {
    lines.push(`${role}:`)
    for (const rule of roles[role]) lines.push(`  - { action: ${rule.action}, resource: ${JSON.stringify(rule.resource)}, effect: ${rule.effect} }`)
  }
  return lines.join("\n")
}

export function permissionDiff(existing: readonly string[], proposed: readonly string[]) {
  const have = new Set(existing)
  const want = new Set(proposed)
  const added = proposed.filter((line) => !have.has(line))
  const kept = existing.filter((line) => !want.has(line))
  const lines: string[] = []
  for (const line of added) lines.push(`+ ${line}`)
  for (const line of kept) lines.push(`kept ${line}`)
  return lines
}

export function ruleLines(rules: readonly Rule[]) {
  return rules.map((rule) => `- { action: ${rule.action}, resource: ${JSON.stringify(rule.resource)}, effect: ${rule.effect} }`)
}

export function specsFromRoles(base: readonly AgentSpec[], roles: RolePermissionSet): AgentSpec[] {
  return base.map((spec) => {
    const role = spec.id as PermissionRole
    if (!(role in roles)) return spec
    return { ...spec, permissions: roles[role] }
  })
}

export function strictDetection(detection: ProjectDetection): ProjectDetection {
  return {
    ...detection,
    status: "strict",
    reason: detection.status === "found" ? "Strict default, chosen instead of the detected commands." : detection.reason,
    commands: { build: [], test: [], lint: [] },
    unclassified: [],
    unclassifiedCommands: [],
  }
}

/** Last matching rule wins. A shell pattern ending in " *" also matches the command with no arguments. */
export function lastMatch(rules: readonly Rule[], action: string, resource: string): Rule["effect"] | "ask" {
  let effect: Rule["effect"] | undefined
  for (const rule of rules) {
    if (rule.action !== "*" && rule.action !== action) continue
    if (!resourceMatches(rule.resource, resource, action)) continue
    effect = rule.effect
  }
  return effect ?? "ask"
}

function resourceMatches(pattern: string, resource: string, action: string) {
  if (pattern === "*") return true
  if (pattern === resource) return true
  if (action === "shell" && pattern.endsWith(" *")) {
    const stem = pattern.slice(0, -2)
    if (resource === stem || resource.startsWith(`${stem} `)) return true
  }
  if (pattern.endsWith("*")) return resource.startsWith(pattern.slice(0, -1))
  return false
}

export function permissionsBlock(detection: ProjectDetection, roles: RolePermissionSet, source: "detected" | "strict") {
  return {
    source,
    ecosystems: detection.ecosystems,
    commands: detection.commands,
    roles,
  }
}

function insertAfterBrace(text: string, brace: number, snippet: string) {
  return `${text.slice(0, brace + 1)}\n${snippet}${text.slice(brace + 1)}`
}

/** Insert the permissions block when the config has none. A permissions object without source is left alone. */
export function withPermissionsConfig(text: string, block: ReturnType<typeof permissionsBlock>, replaceOwned: boolean) {
  const encoded = JSON.stringify(block, null, 2).replace(/\n/g, "\n    ")
  const owned = /"permissions"\s*:\s*\{[\s\S]*?"source"\s*:\s*"(detected|strict|kept)"/.test(text)
  if (/"permissions"\s*:/.test(text) && !owned) return { text, changed: false, kept: true }
  if (/"permissions"\s*:/.test(text) && owned && !replaceOwned) return { text, changed: false, kept: true }
  if (owned && replaceOwned) {
    const start = text.search(/"permissions"\s*:/)
    const brace = text.indexOf("{", start)
    let depth = 0
    let end = brace
    for (; end < text.length; end += 1) {
      if (text[end] === "{") depth += 1
      else if (text[end] === "}") {
        depth -= 1
        if (depth === 0) break
      }
    }
    const next = `${text.slice(0, start)}"permissions": ${encoded}${text.slice(end + 1)}`
    return { text: next, changed: next !== text, kept: false }
  }
  const options = /"options"\s*:\s*\{/.exec(text)
  if (options) {
    const brace = text.indexOf("{", options.index)
    return { text: insertAfterBrace(text, brace, `    "permissions": ${encoded},`), changed: true, kept: false }
  }
  const brace = text.indexOf("{")
  if (brace < 0) return { text, changed: false, kept: false }
  const snippet = `  "plugins": [\n    {\n      "package": "opencode-chief-of-staff",\n      "options": {\n        "permissions": ${encoded}\n      }\n    }\n  ],`
  return { text: insertAfterBrace(text, brace, snippet), changed: true, kept: false }
}

export async function writePermissionsConfig(file: string, block: ReturnType<typeof permissionsBlock>, replaceOwned: boolean) {
  const text = await readFile(file, "utf8").catch(() => "")
  if (!text.trim()) return { changed: false, kept: false, missing: true }
  const next = withPermissionsConfig(text, block, replaceOwned)
  if (next.changed) await writeFile(file, next.text.endsWith("\n") ? next.text : `${next.text}\n`)
  return { changed: next.changed, kept: next.kept, missing: false }
}

export function agentText(spec: AgentSpec) {
  return agentFile(spec)
}

export function modeKeepsPermissions(mode: InitMode, choice: PermissionChoice | undefined) {
  if (choice !== "accept" && choice !== "strict") return true
  if (mode === "skip") return true
  return false
}
