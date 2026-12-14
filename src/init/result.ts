import { copyFile, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { exists } from "../store/paths.ts"

export type InitMode = "skip" | "merge" | "overwrite"

export type InitResult = {
  created: string[]
  skipped: string[]
  updated: string[]
  backedUp: string[]
  notes: string[]
  stateDir?: string
  mode: InitMode
  /** True when the caller omitted a mode and existing files were found (guidance is included). */
  modeGuidance?: boolean
}

export function emptyResult(mode: InitMode, stateDir?: string): InitResult {
  return { created: [], skipped: [], updated: [], backedUp: [], notes: [], stateDir, mode }
}

export async function backupThenWrite(file: string, content: string, result: InitResult, label: string) {
  const bak = `${file}.bak`
  if (await exists(file)) {
    await copyFile(file, bak)
    result.backedUp.push(`${label}.bak`)
  }
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content.endsWith("\n") ? content : `${content}\n`)
  result.updated.push(label)
}
