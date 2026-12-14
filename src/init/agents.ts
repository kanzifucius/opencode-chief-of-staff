import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { agentFile, agentSpecs } from "../agents/prompts.ts"
import { type Config } from "../config/resolve.ts"
import {
  agentText,
  detectForInit,
  modeKeepsPermissions,
  permissionDiff,
  permissionsBlock,
  proposalText,
  ruleLines,
  specsFromRoles,
  strictDetection,
  writePermissionsConfig,
  type PermissionChoice,
} from "./permissions-write.ts"
import { rolePermissions } from "../agents/permissions.ts"
import { exists } from "../store/paths.ts"
import { backupThenWrite, type InitMode, type InitResult } from "./result.ts"

export function mergeAgentFrontmatter(existing: string, wanted: string): { text: string; changed: boolean; added: string[] } {
  const have = splitFrontmatter(existing)
  const need = splitFrontmatter(wanted)
  if (!have || !need) return { text: existing, changed: false, added: [] }

  const haveFields = parseFrontmatterFields(have.fm)
  const needFields = parseFrontmatterFields(need.fm)
  const added: string[] = []
  let description = haveFields.description
  let mode = haveFields.mode
  if (!description && needFields.description) {
    description = needFields.description
    added.push("description")
  }
  if (!mode && needFields.mode) {
    mode = needFields.mode
    added.push("mode")
  }
  const permissions = [...haveFields.permissions]
  for (const rule of needFields.permissions) {
    if (permissions.includes(rule)) continue
    permissions.push(rule)
    added.push(`permission ${rule}`)
  }
  if (!added.length) return { text: existing, changed: false, added: [] }

  const lines = ["---"]
  if (description) lines.push(`description: ${description}`)
  if (mode) lines.push(`mode: ${mode}`)
  for (const line of haveFields.other) lines.push(line)
  if (permissions.length) {
    lines.push("permissions:")
    for (const rule of permissions) lines.push(rule)
  }
  lines.push("---", have.body.endsWith("\n") ? have.body.replace(/\n$/, "") : have.body, "")
  return { text: lines.join("\n"), changed: true, added }
}

export function splitFrontmatter(text: string): { fm: string; body: string } | undefined {
  if (!text.startsWith("---")) return undefined
  const end = text.indexOf("\n---", 3)
  if (end < 0) return undefined
  const fm = text.slice(4, end).replace(/^\r?\n/, "")
  const body = text.slice(end + 4).replace(/^\r?\n/, "")
  return { fm, body }
}

export function parseFrontmatterFields(fm: string) {
  const lines = fm.split(/\r?\n/)
  let description: string | undefined
  let mode: string | undefined
  const permissions: string[] = []
  const other: string[] = []
  let inPermissions = false
  for (const line of lines) {
    if (/^permissions:\s*$/.test(line)) {
      inPermissions = true
      continue
    }
    if (inPermissions) {
      if (/^\s+- /.test(line)) {
        permissions.push(line)
        continue
      }
      inPermissions = false
    }
    const desc = /^description:\s*(.*)$/.exec(line)
    if (desc) {
      description = desc[1]
      continue
    }
    const modeMatch = /^mode:\s*(.*)$/.exec(line)
    if (modeMatch) {
      mode = modeMatch[1]
      continue
    }
    if (line.trim()) other.push(line)
  }
  return { description, mode, permissions, other }
}

function permissionsOf(text: string) {
  const lines = text.split(/\r?\n/)
  const found: string[] = []
  let inPermissions = false
  for (const line of lines) {
    if (/^permissions:\s*$/.test(line)) {
      inPermissions = true
      continue
    }
    if (inPermissions) {
      if (/^\s+- /.test(line)) found.push(line.trim())
      else inPermissions = false
    }
  }
  return found
}

function replacePromptKeepingPermissions(existing: string, wanted: string) {
  const kept = permissionsOf(existing)
  if (!kept.length) return wanted
  const lines = wanted.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  let replaced = false
  for (const line of lines) {
    if (/^permissions:\s*$/.test(line)) {
      out.push("permissions:")
      for (const rule of kept) out.push(`  ${rule}`)
      skipping = true
      replaced = true
      continue
    }
    if (skipping) {
      if (/^\s+- /.test(line)) continue
      skipping = false
    }
    out.push(line)
  }
  if (!replaced) return wanted
  return out.join("\n")
}

async function writeAgentDefinitions(
  folder: string,
  cfg: Config,
  result: InitResult,
  specs = agentSpecs(cfg),
  choice: PermissionChoice | undefined = undefined,
) {
  await mkdir(folder, { recursive: true })
  const mode = result.mode
  const keepExisting = modeKeepsPermissions(mode, choice)
  for (const spec of specs) {
    const file = path.join(folder, `${spec.id}.md`)
    const wanted = agentText(spec)
    if (!(await exists(file))) {
      await writeFile(file, wanted)
      result.created.push(file)
      continue
    }
    if (mode === "overwrite") {
      const existing = await readFile(file, "utf8")
      const next = permissionsOf(existing).length ? replacePromptKeepingPermissions(existing, wanted) : wanted
      if (permissionsOf(existing).length && permissionsOf(existing).join("\n") !== permissionsOf(wanted).join("\n"))
        result.notes.push(`Left the permissions block in ${path.basename(file)} unchanged.`)
      await backupThenWrite(file, next, result, file)
      result.notes.push(`Overwrote ${path.basename(file)} (previous copy at ${path.basename(file)}.bak).`)
      continue
    }
    if (mode === "merge") {
      const existing = await readFile(file, "utf8")
      if (permissionsOf(existing).length) {
        result.skipped.push(file)
        result.notes.push(`Left the existing permissions block in ${path.basename(file)}. Merge does not rewrite it.`)
        continue
      }
      const merged = mergeAgentFrontmatter(existing, wanted)
      if (merged.changed) {
        await writeFile(file, merged.text.endsWith("\n") ? merged.text : `${merged.text}\n`)
        result.updated.push(`${file} (+ ${merged.added.join(", ")})`)
        result.notes.push(`Merged agent frontmatter into ${path.basename(file)}: ${merged.added.join(", ")}.`)
      } else result.skipped.push(file)
      continue
    }
    result.skipped.push(file)
  }
}

export async function applyPermissions(
  here: string,
  home: string | undefined,
  configDir: string,
  agentsDir: string,
  cfg: Config,
  result: InitResult,
  mode: InitMode,
  sessionID: string,
  opts?: {
    permissions?: PermissionChoice
    askPermissions?: (sessionID: string) => Promise<PermissionChoice | "cancel">
    progress?: (text: string) => Promise<void>
    agents?: string[]
    skipDetectNotice?: boolean
    extraCommands?: string[]
  },
) {
  if (!opts?.skipDetectNotice) await opts?.progress?.("Detecting the project for the permission proposal.")
  const detected = await detectForInit(here, home, cfg)
  const detection = opts?.extraCommands?.length
    ? { ...detected, commands: { ...detected.commands, test: [...detected.commands.test, ...opts.extraCommands] } }
    : detected
  const proposed = rolePermissions(detection, cfg)
  result.notes.push(proposalText(detection, proposed))
  result.notes.push(`Detection read ${here}.`)
  let choice = opts?.permissions
  if (!choice && opts?.askPermissions) {
    try {
      await opts.progress?.("Asking which permission rules to write. The form defaults to keep.")
      const answered = await opts.askPermissions(sessionID)
      choice = answered === "cancel" ? "keep" : answered
      if (answered === "cancel") result.notes.push("The permission form was cancelled. Permission rules were left unchanged.")
    } catch (error) {
      choice = "keep"
      const reason = error instanceof Error ? error.message : String(error)
      result.notes.push(`Could not ask about permissions (${reason}). Permission rules were left unchanged.`)
      await opts.progress?.(`Could not ask about permissions (${reason}). Permission rules were left unchanged.`)
    }
  }
  if (!choice) {
    choice = "keep"
    result.notes.push("Permissions were not written because this run was non-interactive. Pass --permissions accept, --permissions strict, or --yes.")
  }
  const writeNew = choice === "accept" || choice === "strict"
  const detectionForWrite = choice === "strict" ? strictDetection(detection) : detection
  const roles = rolePermissions(detectionForWrite, cfg)
  const wanted = opts?.agents?.length ? new Set(opts.agents) : undefined
  const chosen = (writeNew ? specsFromRoles(agentSpecs(cfg), roles) : agentSpecs(cfg)).filter((spec) => !wanted || wanted.has(spec.id))
  const specs = chosen
  if (writeNew && mode === "skip") {
    result.notes.push("Mode skip prints the proposal and does not change permission rules on files that already exist.")
  }
  for (const spec of specs) {
    const file = path.join(agentsDir, `${spec.id}.md`)
    if (!(await exists(file))) continue
    const existing = permissionsOf(await readFile(file, "utf8"))
    const diff = permissionDiff(existing, ruleLines(spec.permissions))
    if (diff.length) result.notes.push(`Permission diff for ${spec.id}:\n${diff.join("\n")}`)
  }
  const effectiveChoice = writeNew && mode !== "skip" ? choice : writeNew && mode === "skip" ? choice : "keep"
  await writeAgentDefinitions(agentsDir, cfg, result, specs, effectiveChoice)
  if (!writeNew) return
  const configFile = await configPath(configDir)
  if (!configFile) {
    result.notes.push("No OpenCode config file was found, so the permissions block was not written.")
    return
  }
  const written = await writePermissionsConfig(
    configFile,
    permissionsBlock(detectionForWrite, roles, choice === "strict" ? "strict" : "detected"),
    true,
  )
  if (written.kept) result.notes.push(`Left the existing permissions object in ${path.basename(configFile)} unchanged.`)
  else if (written.changed) result.updated.push(`${path.basename(configFile)} (permissions)`)
}

export async function configPath(dir: string) {
  for (const rel of [".opencode/opencode.jsonc", ".opencode/opencode.json", "opencode.jsonc", "opencode.json"]) {
    const file = path.join(dir, rel)
    if (await exists(file)) return file
  }
  return undefined
}
