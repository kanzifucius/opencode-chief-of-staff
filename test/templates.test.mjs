import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { standardsPrompt, specPrompt } from "../src/policy/review.ts"
import { TEMPLATE_VARS, renderTemplate } from "../src/templates.ts"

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
  assert.throws(() => renderTemplate("handoff/report.md", {}), /Missing placeholder \{\{replyLines\}\}/)
  assert.throws(() => renderTemplate("handoff/report.md", { replyLines: 3, report: "r", extra: "no" }), /Unexpected placeholder \{\{extra\}\}/)
})

test("review prompts leave no template placeholder", () => {
  const standards = standardsPrompt({ files: ["CODING_STANDARDS.md"], baseCommit: "abc", report: "reports/T-1-standards.md" })
  const spec = specPrompt({ problem: "G", solution: "S", doneWhen: "npm test", ac: "WHEN", seams: "api", baseCommit: "abc", report: "r.md" })
  assert.equal(standards.includes("{{"), false)
  assert.equal(spec.includes("{{"), false)
})

test("packaged agent files are present with frontmatter and the managed marker", async () => {
  for (const id of ["chief", "scout", "worker", "reviewer", "pr-creator"]) {
    const text = await readFile(path.join(root, "agents", `${id}.md`), "utf8")
    assert.match(text, /^---\n[\s\S]*?description:/, id)
    assert.match(text, /chief-of-staff: managed file/, id)
    assert.equal(text.includes("{{"), false, id)
  }
})

test("packaged chief prompt carries the areas-first rule", async () => {
  const text = await readFile(path.join(root, "agents", "chief.md"), "utf8")
  assert.match(text, /## Areas first/)
  assert.match(text, /Do not grep for a repo/)
  assert.ok(text.indexOf("## Areas first") < text.indexOf("## Delegating"))
})
