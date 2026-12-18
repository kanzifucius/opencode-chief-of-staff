import assert from "node:assert/strict"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { areaStartupWarnings, formatAreaRepos, formatAreasList, formatPointer, loadAreas } from "../src/tools/areas.ts"

async function home(text) {
  const dir = await mkdtemp(path.join(tmpdir(), "areas-schema-"))
  await mkdir(path.join(dir, "areas"))
  await writeFile(path.join(dir, "areas", "pay.md"), text)
  return dir
}

const RICH = `---
summary: Money.
keywords: billing, invoices
environments: dev=dev-eks, prd=prd-eks
repos:
  - name: api
    path: repos/api
    deployedBy: gitops
    checks: npm test && npm run lint
    setup: node 22
    release: tag vX.Y.Z
  - name: plain
    path: repos/plain
---

# Pay
`

test("new area and repo keys parse and are shown", async () => {
  const cfg = resolveConfig({})
  const loaded = await loadAreas(cfg, await home(RICH))
  assert.deepEqual(loaded.issues, [])
  const area = loaded.areas[0]
  assert.deepEqual(area.keywords, ["billing", "invoices"])
  assert.deepEqual(area.environments, [{ env: "dev", cluster: "dev-eks" }, { env: "prd", cluster: "prd-eks" }])
  const [api, plain] = area.repos
  assert.equal(api.deployedBy, "gitops")
  assert.equal(api.checks, "npm test && npm run lint")
  assert.equal(api.setup, "node 22")
  assert.equal(api.release, "tag vX.Y.Z")
  assert.equal(plain.checks, undefined)
  const text = formatAreaRepos(area)
  assert.match(text, /keywords: billing, invoices/)
  assert.match(text, /environments: dev=dev-eks, prd=prd-eks/)
  assert.match(text, /deployedBy: gitops/)
  const pointer = formatPointer(api)
  for (const line of ["deployedBy: gitops", "checks: npm test && npm run lint", "setup: node 22", "release: tag vX.Y.Z"])
    assert.match(pointer, new RegExp(`^${line}$`, "m"))
  assert.doesNotMatch(formatPointer(plain), /deployedBy|checks:/)
  assert.doesNotMatch(formatAreasList(loaded.areas, []), /keywords:/)
})

test("unknown keys warn with file and key, and the file still loads", async () => {
  const cfg = resolveConfig({})
  const dir = await home("---\nowner: me\nrepos:\n  - name: api\n    path: repos/api\n    colour: red\n    purpose: Pay.\n---\n\n# Pay\n")
  const loaded = await loadAreas(cfg, dir)
  assert.equal(loaded.areas[0].repos[0].purpose, "Pay.")
  assert.equal(loaded.all.length, 1)
  const warnings = loaded.issues.filter((i) => i.kind === "unknown-key")
  assert.equal(warnings.length, 2)
  assert.ok(warnings.every((w) => w.file === "areas/pay.md"))
  assert.ok(warnings.some((w) => /owner/.test(w.detail)))
  assert.ok(warnings.some((w) => /colour/.test(w.detail)))
  assert.ok((await areaStartupWarnings(cfg, dir)).some((w) => /colour/.test(w)))
})

test("list and block values for new keys are invalid but do not drop the file", async () => {
  const cfg = resolveConfig({})
  const dir = await home(
    "---\nkeywords:\n  - a\n  - b\nrepos:\n  - name: api\n    path: repos/api\n    checks: |\n      npm test\n      npm run lint\n    setup: ok\n  - name: two\n    path: repos/two\n    release:\n      - x\n---\n\n# Pay\n",
  )
  const loaded = await loadAreas(cfg, dir)
  const bad = loaded.issues.filter((i) => i.kind === "invalid-value")
  assert.equal(bad.length, 3)
  assert.ok(bad.some((b) => /keywords/.test(b.detail)))
  assert.ok(bad.some((b) => /checks/.test(b.detail)))
  assert.ok(bad.some((b) => /release/.test(b.detail)))
  assert.equal(loaded.areas[0].repos.length, 2)
  assert.equal(loaded.areas[0].repos[0].setup, "ok")
  assert.equal(loaded.areas[0].repos[0].checks, undefined)
})
