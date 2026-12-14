// Renders the files that repeat what the source says: README.md from README.tmpl.md, and examples/agents/*.md
// from src/agents/prompts.ts, which fills templates/prompts with the same renderTemplate the plugin uses.
// The package name and repository come from package.json, the one place they are set.
//   node scripts/render.mjs          write the files
//   node scripts/render.mjs --check  fail if any file is out of date
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { agentFile, agentSpecs } from "../src/agents/prompts.ts"
import { DEFAULTS } from "../src/config/resolve.ts"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export async function rendered() {
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
  const repo = /github\.com\/(.+?)(?:\.git)?$/.exec(pkg.repository.url)[1]
  const values = { name: pkg.name, repo, version: pkg.version }
  const template = await readFile(path.join(root, "README.tmpl.md"), "utf8")
  const files = { "README.md": template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]) }
  for (const spec of agentSpecs(DEFAULTS)) files[`examples/agents/${spec.id}.md`] = agentFile(spec)
  return files
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stale = []
  for (const [file, text] of Object.entries(await rendered())) {
    const target = path.join(root, file)
    if (process.argv.includes("--check")) {
      if ((await readFile(target, "utf8").catch(() => "")) !== text) stale.push(file)
    } else {
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, text)
    }
  }
  if (stale.length) {
    console.error(`Out of date: ${stale.join(", ")}. Run: npm run render`)
    process.exit(1)
  }
}
