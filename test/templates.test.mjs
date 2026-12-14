import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { agentSpecs } from "../src/agents/prompts.ts"
import { DEFAULTS, resolveConfig } from "../src/config/resolve.ts"
import { standardsPrompt, specPrompt } from "../src/policy/review.ts"
import { TEMPLATE_VARS, renderTemplate } from "../src/templates.ts"
import { rendered } from "../scripts/render.mjs"

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const templatesRoot = path.join(root, "templates")

async function templateFiles(dir = templatesRoot, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...(await templateFiles(path.join(dir, entry.name), rel)))
    else files.push(rel)
  }
  return files.sort()
}

async function sourceText() {
  const chunks = []
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith(".ts") && entry.name !== "templates.ts") chunks.push(await readFile(full, "utf8"))
    }
  }
  await walk(path.join(root, "src"))
  return chunks.join("\n")
}

test("every template file is declared, referenced, and filled without a leftover placeholder", async () => {
  const files = await templateFiles()
  assert.deepEqual(files, Object.keys(TEMPLATE_VARS).sort())
  const source = await sourceText()
  for (const file of files) {
    const text = await readFile(path.join(templatesRoot, file), "utf8")
    const keys = [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1])
    assert.deepEqual([...new Set(keys)].sort(), [...TEMPLATE_VARS[file]].sort(), file)
    assert.match(source, new RegExp(file.replaceAll("/", "\\/")))
    const vars = Object.fromEntries(TEMPLATE_VARS[file].map((key) => [key, `value-${key}`]))
    const filled = renderTemplate(file, vars)
    assert.equal(filled.includes("{{"), false, file)
    for (const key of TEMPLATE_VARS[file]) assert.equal(filled.includes(`value-${key}`), true, `${file} ${key}`)
  }
  assert.throws(() => renderTemplate("prompts/worker/report.md", {}), /Missing placeholder \{\{replyLines\}\}/)
  assert.throws(() => renderTemplate("prompts/worker/report.md", { replyLines: 3, extra: "no" }), /Unexpected placeholder \{\{extra\}\}/)
})

test("default and flagged prompts leave no template placeholder", () => {
  const configs = [
    DEFAULTS,
    resolveConfig({}),
    resolveConfig({
      features: { reviewAxes: true, seams: true, spec: true, grill: true, prototype: true, bugLoop: true, frontier: true },
    }),
  ]
  for (const cfg of configs) {
    for (const spec of agentSpecs(cfg)) assert.equal(spec.prompt.includes("{{"), false, spec.id)
  }
  const standards = standardsPrompt({ files: ["CODING_STANDARDS.md"], baseCommit: "abc", report: "reports/T-1-standards.md" })
  const spec = specPrompt({ goal: "G", scope: "S", doneWhen: "npm test", ac: "WHEN", seams: "api", baseCommit: "abc", report: "r.md" })
  assert.equal(standards.includes("{{"), false)
  assert.equal(spec.includes("{{"), false)
})

test("rendered agent examples match the default prompts", async () => {
  const files = await rendered()
  for (const spec of agentSpecs(DEFAULTS)) {
    const example = files[`examples/agents/${spec.id}.md`]
    assert.equal(typeof example, "string")
    assert.match(example, new RegExp(spec.prompt.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  }
})
