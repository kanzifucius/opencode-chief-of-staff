import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { exists } from "../store/paths.ts"
import type { InitStep } from "./ensure.ts"

const PACKAGED = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills")

// Skills the workflow names but does not ship. /chief-init only warns when one is missing.
export const RECOMMENDED_SKILLS = ["grilling", "tdd", "code-review", "pr", "domain-modeling"] as const

const PROJECT_ROOTS = [".agents/skills", ".opencode/skills", ".claude/skills"]
const GLOBAL_ROOTS = [".agents/skills", ".config/opencode/skills", ".claude/skills"]

export async function packagedSkillIds() {
  const names = await readdir(PACKAGED).catch(() => [] as string[])
  return names.filter((name) => !name.startsWith(".")).sort()
}

async function skillExists(base: string, name: string, global = true) {
  const roots = [
    ...PROJECT_ROOTS.map((root) => path.join(base, root)),
    ...(global ? GLOBAL_ROOTS.map((root) => path.join(homedir(), root)) : []),
  ]
  for (const root of roots) {
    if (await exists(path.join(root, name, "SKILL.md"))) return true
  }
  return false
}

// Copies each packaged glue skill into the project when the project has none of that name, even if a global copy exists. An existing project skill is never touched.
export async function ensureSkills(base: string, steps: InitStep[], notes: string[]) {
  for (const id of await packagedSkillIds()) {
    const rel = `.agents/skills/${id}/SKILL.md`
    if (await skillExists(base, id, false)) {
      steps.push({ file: rel, action: "unchanged" })
      continue
    }
    const file = path.join(base, rel)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, await readFile(path.join(PACKAGED, id, "SKILL.md"), "utf8"))
    steps.push({ file: rel, action: "created" })
  }
  const missing: string[] = []
  for (const name of RECOMMENDED_SKILLS) if (!(await skillExists(base, name))) missing.push(name)
  if (missing.length) {
    notes.push(`Skills not installed: ${missing.join(", ")}. The chief prompt prefers them and carries a short fallback, so work continues without them. Install them under .agents/skills/ for the full workflow.`)
  }
}
