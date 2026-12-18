import assert from "node:assert/strict"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { areaStartupWarnings, areasPromptSection, loadAreas } from "../src/tools/areas.ts"

const file = (clone) =>
  ["---", "repos:", "  - name: shared", "    path: repos/shared", `    clone: ${clone}`, "---", "", "# Area", "", "Prose.\n"].join("\n")

test("a repo listed in two area files is reported once, first entry wins", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "areas-dup-"))
  await mkdir(path.join(home, "areas"))
  await writeFile(path.join(home, "areas", "a.md"), file("https://example.com/a.git"))
  await writeFile(path.join(home, "areas", "b.md"), file("https://example.com/b.git"))
  const cfg = resolveConfig({})
  const loaded = await loadAreas(cfg, home)
  assert.equal(loaded.issues.length, 1)
  assert.equal(loaded.issues[0].kind, "duplicate-repo")
  assert.match(loaded.issues[0].detail, /shared/)
  assert.match(loaded.issues[0].detail, /areas\/a\.md/)
  assert.match(loaded.issues[0].detail, /areas\/b\.md/)
  assert.equal(loaded.all.length, 1)
  assert.equal(loaded.all[0].clone, "https://example.com/a.git")
  assert.deepEqual(loaded.areas.map((a) => a.repos.length), [1, 1])
  const warnings = await areaStartupWarnings(cfg, home)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /shared/)
  assert.doesNotMatch(warnings[0], /Rewrite/)
  assert.match(areasPromptSection(loaded.issues), /areas\/b\.md/)
})
