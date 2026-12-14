import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const cache = new Map<string, string>()

function templatePath(rel: string) {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "templates", rel)
}

// Read once. A missing file fails setup with the path, so a blank prompt cannot ship.
export function readTemplate(rel: string): string {
  const cached = cache.get(rel)
  if (cached !== undefined) return cached
  const file = templatePath(rel)
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    throw new Error(`Missing template ${file}`)
  }
  cache.set(rel, text)
  return text
}

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => {
    if (!(key in vars)) throw new Error(`Missing placeholder {{${key}}}`)
    return vars[key]
  })
}
