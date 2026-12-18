import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import "./harness.mjs"
import { resolveConfig } from "../src/config/resolve.ts"
import { openStore } from "../src/store/paths.ts"
import { auditAreas, auditCommand, auditTool, formatAudit } from "../src/tools/areas-audit.ts"

const git = (cwd, env, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, ...env } }).trim()
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString()
const at = (date) => ({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })

async function repo(dir, origin, date = new Date().toISOString(), files = { "README.md": "hi\n" }) {
  await mkdir(dir, { recursive: true })
  git(dir, {}, "init", "-q", "-b", "main")
  git(dir, {}, "config", "user.email", "a@b.c")
  git(dir, {}, "config", "user.name", "t")
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
  git(dir, at(date), "add", "-A")
  git(dir, at(date), "commit", "-q", "-m", "c")
  if (origin) git(dir, {}, "remote", "add", "origin", origin)
}

async function commitFile(home, rel, text, date) {
  await mkdir(path.dirname(path.join(home, rel)), { recursive: true })
  await writeFile(path.join(home, rel), text)
  git(home, at(date), "add", rel)
  git(home, at(date), "commit", "-q", "-m", `add ${rel}`)
}

async function fixture() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "audit-")))
  await repo(home, undefined, daysAgo(400))
  // api: newer commits than its old notes; web: fresh note.
  await repo(path.join(home, "repos/api"), "git@corp.test:team/api.git", daysAgo(5), { "package.json": '{"scripts":{"test":"x"}}' })
  await repo(path.join(home, "repos/web"), "https://corp.test/team/web.git", daysAgo(5))
  await repo(path.join(home, "repos/stray"), "https://corp.test/team/stray.git")
  const old = [
    "---",
    "repos:",
    "  - name: api",
    "    clone: https://other.corp.test/team/api.git",
    "    branch: develop",
    "    notes: See src/missing/thing.ts before editing.",
    "    checks: npm test && npm run nope",
    "  - name: ghost",
    "    purpose: Not on disk.",
    "---",
    "",
    "# Pay",
    "",
    "The api service handles payments end to end.",
    "",
    "Generic text about the area.",
    "",
  ].join("\n")
  await commitFile(home, "areas/pay.md", old, daysAgo(200))
  const fresh = ["---", "summary: Web.", "repos:", "  - name: web", "    purpose: UI.", "    notes: Fresh note.", "---", "", "# Web", ""].join("\n")
  await commitFile(home, "areas/web.md", fresh, new Date().toISOString())
  return home
}

const cfg = resolveConfig({})
const by = (res, check, repoName) => res.problems.filter((p) => p.check === check && (!repoName || p.repo === repoName))

test("each check yields a problem with severity, location and a suggested fix", async () => {
  const home = await fixture()
  const res = await auditAreas(cfg, home)
  const need = [
    ["structure:missing-summary", "warning"],
    ["structure:missing-purpose", "warning"],
    ["repo-on-disk", "warning"],
    ["clone-vs-origin", "warning"],
    ["branch", "warning"],
    ["stale-notes", "warning"],
    ["notes-missing-path", "warning"],
    ["coverage", "info"],
    ["prose-single-repo", "info"],
    ["checks-command", "info"],
  ]
  for (const [check, severity] of need) {
    const found = by(res, check)
    assert.ok(found.length, `missing ${check}`)
    assert.equal(found[0].severity, severity)
    assert.ok(found[0].fix && found[0].message)
    if (check !== "coverage") assert.ok(found[0].file, `${check} has a file`)
  }
  assert.equal(by(res, "coverage")[0].repo, "stray")
  assert.equal(by(res, "stale-notes")[0].line, 6)
  assert.match(by(res, "checks-command")[0].message, /nope/)
  assert.equal(by(res, "repo-on-disk")[0].repo, "ghost")
})

test("a note last committed over 90 days ago with newer repo commits is flagged; a fresh one is not", async () => {
  const home = await fixture()
  const res = await auditAreas(cfg, home)
  assert.equal(by(res, "stale-notes", "api").length, 1)
  assert.equal(by(res, "stale-notes", "web").length, 0)
  // Same stale note, but the repo has no newer commit: not flagged.
  const quiet = await auditAreas(cfg, home, { now: Date.now() - 365 * 86_400_000 })
  assert.equal(by(quiet, "stale-notes").length, 0)
})

test("structure issues, duplicates and oversize files are reported; one area can be audited", async () => {
  const home = await fixture()
  await commitFile(home, "areas/dup.md", "---\nsummary: D.\nunknown: x\nrepos:\n  - name: web\n    purpose: p\n---\n" + "line\n".repeat(160), new Date().toISOString())
  const res = await auditAreas(cfg, home)
  assert.ok(by(res, "structure:duplicate-repo").length)
  assert.equal(by(res, "structure:duplicate-repo")[0].severity, "error")
  assert.ok(by(res, "structure:unknown-key").length)
  assert.equal(by(res, "size")[0].severity, "info")
  const one = await auditAreas(cfg, home, { area: "web" })
  assert.ok(one.problems.every((p) => p.area === "web" || !p.area))
  assert.equal(by(one, "coverage").length, 0)
  await assert.rejects(auditAreas(cfg, home, { area: "nope" }), /No area/)
})

test("output proposes an edit for every affected area file and never writes", async () => {
  const home = await fixture()
  const before = await Promise.all(["areas/pay.md", "areas/web.md"].map((f) => readFile(path.join(home, f), "utf8")))
  const res = await auditAreas(cfg, home)
  const files = new Set(res.problems.map((p) => p.file).filter(Boolean))
  for (const f of files) assert.ok(res.edits.some((e) => e.file === f), `edit for ${f}`)
  const pay = res.edits.find((e) => e.file === "areas/pay.md")
  assert.ok(pay.changes.length >= 3)
  const text = formatAudit(res)
  assert.match(text, /### areas\/pay\.md/)
  assert.match(text, /\+ {4}purpose: TODO/)
  assert.match(text, /\+ {4}clone: git@corp\.test:team\/api\.git/)
  assert.match(text, /\+summary: TODO/)
  assert.match(text, /stray/)
  const after = await Promise.all(["areas/pay.md", "areas/web.md"].map((f) => readFile(path.join(home, f), "utf8")))
  assert.deepEqual(after, before)
  assert.equal(git(home, {}, "status", "--porcelain"), "?? repos/")
})

test("areas_audit tool and /chief-audit command return the report", async () => {
  const home = await fixture()
  const store = openStore(home)
  const out = await auditTool(cfg, store).execute({})
  assert.match(out.content, /\[warning\] stale-notes/)
  const said = []
  await auditCommand(cfg, store, async (sid, text) => said.push(text)).execute({ sessionID: "s", prompt: { text: "web" } })
  assert.match(said[0], /areas_audit for web/)
  assert.match(said[0], /until the user approves/)
  said.length = 0
  await auditCommand(cfg, store, async (sid, text) => said.push(text)).execute({ sessionID: "s", prompt: { text: "a b" } })
  assert.match(said[0], /optional area name/)
})
