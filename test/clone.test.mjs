import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveConfig, stateDirOf } from "../src/config/resolve.ts"
import { ensureHome, formatInit } from "../src/init/command.ts"
import { areasBlock, mergeAreasBlock, AREAS_BEGIN, AREAS_END } from "../src/init/ensure.ts"
import { openStore } from "../src/store/paths.ts"
import { cloneRepos, formatCloneReport, isPlaceholderUrl, sameRemote } from "../src/tools/clone.ts"

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()
const exists = (p) =>
  stat(p).then(
    () => true,
    () => false,
  )

function area(repos, title = "Billing") {
  const lines = ["---", "repos:"]
  for (const r of repos) {
    lines.push(`  - name: ${r.name}`, `    path: ${r.path}`)
    if (r.clone) lines.push(`    clone: ${r.clone}`)
    if (r.branch) lines.push(`    branch: ${r.branch}`)
  }
  lines.push("---", "", `# ${title}`, "", "Repos in this area.\n")
  return lines.join("\n")
}

async function bareRepo(root, name, { branch = "main", agentsMd = false } = {}) {
  const src = path.join(root, "src", name)
  await mkdir(src, { recursive: true })
  git(src, "init", "-q", "-b", branch)
  await writeFile(path.join(src, "README.md"), `# ${name}\n`)
  if (agentsMd) await writeFile(path.join(src, "AGENTS.md"), "# agents\n")
  git(src, "add", ".")
  git(src, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init")
  const bare = path.join(root, "remotes", `${name}.git`)
  await mkdir(path.dirname(bare), { recursive: true })
  execFileSync("git", ["clone", "-q", "--bare", src, bare])
  return bare
}

async function setup() {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "chief-clone-")))
  const remotes = await realpath(await mkdtemp(path.join(tmpdir(), "chief-remotes-")))
  const cfg = resolveConfig({})
  const store = openStore(home, stateDirOf(cfg))
  await mkdir(path.join(home, "areas"), { recursive: true })
  await mkdir(path.join(home, "repos"), { recursive: true })
  return {
    home,
    remotes,
    cfg,
    store,
    put: (rel, text) => writeFile(path.join(home, rel), text),
  }
}

test("isPlaceholderUrl spots the example clone URLs only", () => {
  assert.equal(isPlaceholderUrl("https://github.com/example/payments-api.git"), true)
  assert.equal(isPlaceholderUrl("https://example.com/contract.git"), true)
  assert.equal(isPlaceholderUrl("git@example.org:team/x.git"), true)
  assert.equal(isPlaceholderUrl("https://github.com/acme/app.git"), false)
  assert.equal(isPlaceholderUrl("file:///tmp/app.git"), false)
})

test("sameRemote treats ssh, https and .git spellings of one repo as equal", () => {
  assert.equal(sameRemote("git@github.com:Acme/App.git", "https://github.com/Acme/App"), true)
  assert.equal(sameRemote("https://user@GitHub.com/acme/app.git/", "ssh://git@github.com/acme/app"), true)
  assert.equal(sameRemote("https://github.com/acme/app.git", "https://github.com/acme/other.git"), false)
})

test("cloneRepos clones missing repos to the area path, keeps present ones, and reports the rest", async () => {
  const h = await setup()
  const app = await bareRepo(h.remotes, "app", { agentsMd: true })
  const api = await bareRepo(h.remotes, "api", { branch: "trunk" })
  const other = await bareRepo(h.remotes, "other")
  await h.put(
    "areas/billing.md",
    area([
      { name: "app", path: "repos/app", clone: app },
      { name: "api", path: "repos/api", clone: api, branch: "trunk" },
      {
        name: "demo",
        path: "repos/demo",
        clone: "https://github.com/example/payments-api.git",
      },
      { name: "nourl", path: "repos/nourl" },
    ]),
  )
  await h.put(
    "areas/ops.md",
    area(
      [
        { name: "plain", path: "repos/plain", clone: other },
        { name: "moved", path: "repos/moved", clone: app },
        { name: "app", path: "repos/app-dup", clone: app },
      ],
      "Ops",
    ),
  )
  await mkdir(path.join(h.home, "repos/plain"), { recursive: true })
  execFileSync("git", ["clone", "-q", other, path.join(h.home, "repos/moved")])
  execFileSync("git", ["clone", "-q", other, path.join(h.home, "repos/stray")])

  const dry = await cloneRepos(h.cfg, h.store, { dryRun: true })
  const status = (report) => Object.fromEntries(report.results.map((r) => [r.name, r.status]))
  assert.equal(status(dry).app, "would-clone")
  assert.equal(await exists(path.join(h.home, "repos/app")), false)

  const report = await cloneRepos(h.cfg, h.store)
  const s = status(report)
  assert.equal(s.app, "cloned")
  assert.equal(s.api, "cloned")
  assert.equal(s.demo, "placeholder")
  assert.equal(s.nourl, "no-clone-url")
  assert.equal(s.plain, "not-git")
  assert.equal(s.moved, "mismatch")
  assert.equal(git(path.join(h.home, "repos/api"), "rev-parse", "--abbrev-ref", "HEAD"), "trunk")
  assert.equal(report.duplicates.length, 1)

  const text = formatCloneReport(report, h.cfg)
  assert.match(text, /Repos: 2 cloned/)
  assert.match(text, /No AGENTS\.md yet:[^\n]*api/)
  assert.doesNotMatch(text, /Not in any area file/)

  const again = await cloneRepos(h.cfg, h.store)
  assert.equal(status(again).app, "present")
})

test("cloneRepos narrows to one area or one repo and refuses an unknown name", async () => {
  const h = await setup()
  const app = await bareRepo(h.remotes, "app")
  const ops = await bareRepo(h.remotes, "ops")
  await h.put("areas/billing.md", area([{ name: "app", path: "repos/app", clone: app }]))
  await h.put("areas/ops.md", area([{ name: "ops", path: "repos/ops", clone: ops }], "Ops"))
  const one = await cloneRepos(h.cfg, h.store, { target: "ops" })
  assert.deepEqual(
    one.results.map((r) => [r.name, r.status]),
    [["ops", "cloned"]],
  )
  assert.equal(await exists(path.join(h.home, "repos/app")), false)
  const repo = await cloneRepos(h.cfg, h.store, { target: "app" })
  assert.deepEqual(
    repo.results.map((r) => [r.name, r.status]),
    [["app", "cloned"]],
  )
  await assert.rejects(cloneRepos(h.cfg, h.store, { target: "ghost" }), /No area or repo named "ghost"/)
})

test("cloneRepos reports a failed clone without stopping the others", async () => {
  const h = await setup()
  const app = await bareRepo(h.remotes, "app")
  await h.put(
    "areas/billing.md",
    area([
      { name: "app", path: "repos/app", clone: app },
      {
        name: "gone",
        path: "repos/gone",
        clone: path.join(h.remotes, "missing.git"),
      },
    ]),
  )
  const report = await cloneRepos(h.cfg, h.store)
  const by = Object.fromEntries(report.results.map((r) => [r.name, r]))
  assert.equal(by.app.status, "cloned")
  assert.equal(by.gone.status, "failed")
  assert.ok(by.gone.detail)
})

test("the areas block is replaced between markers and a hand-written section is left alone", () => {
  const block = areasBlock([
    {
      name: "billing",
      title: "Billing",
      file: "areas/billing.md",
      repos: [{}, {}],
    },
  ])
  assert.match(block, /billing/)
  const fresh = mergeAreasBlock("# Home\n", block, "## Areas\n")
  assert.equal(fresh.changed, true)
  assert.ok(fresh.text.includes(AREAS_BEGIN) && fresh.text.includes(AREAS_END))
  const same = mergeAreasBlock(fresh.text, block, "## Areas\n")
  assert.equal(same.changed, false)
  const hand = mergeAreasBlock("# Home\n\n## Areas\n\n- mine\n", block, "## Areas\n")
  assert.equal(hand.changed, false)
  assert.equal(hand.handWritten, true)
})

test("/chief-init lists areas in AGENTS.md and says how many pointers are not cloned", async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "chief-init-areas-")))
  await writeFile(path.join(dir, "opencode.jsonc"), "{}\n")
  const cfg = resolveConfig({})
  const store = openStore(dir, stateDirOf(cfg))
  const first = formatInit(await ensureHome(dir, store, cfg))
  assert.match(first, /example clone URL/)
  const agents = await readFile(path.join(dir, "AGENTS.md"), "utf8")
  assert.match(agents, /<!-- chief:areas:begin -->[\s\S]*billing[\s\S]*<!-- chief:areas:end -->/)
  await writeFile(
    path.join(dir, "areas/ops.md"),
    area([{ name: "ops", path: "repos/ops", clone: "file:///nowhere/ops.git" }], "Ops"),
  )
  const second = formatInit(await ensureHome(dir, store, cfg))
  assert.match(second, /1 not cloned yet/)
  assert.match(second, /\/chief clone/)
  assert.match(await readFile(path.join(dir, "AGENTS.md"), "utf8"), /- ops/)
  assert.equal(await exists(path.join(dir, "repos/ops")), false)
})

test("an area summary comes from front matter, else the first prose sentence, and repo purpose is shown", async () => {
  const { parseAreaFile, firstSentence, formatAreaRepos, formatPointer } = await import("../src/tools/areas.ts")
  const cfg = resolveConfig({})
  const declared = parseAreaFile(
    "---\nsummary: Money in and out.\nrepos:\n  - name: pay\n    path: code/pay\n    purpose: Takes card payments.\n---\n\n# Billing\n\nOther prose.\n",
    "billing",
    "areas/billing.md",
    cfg,
  )
  assert.equal(declared.ok, true)
  assert.equal(declared.summary, "Money in and out.")
  assert.equal(declared.repos[0].purpose, "Takes card payments.")
  const info = { name: "billing", file: "areas/billing.md", summary: declared.summary, body: "", repos: declared.repos }
  assert.match(formatAreaRepos(info), /Money in and out\.[\s\S]*purpose: Takes card payments\./)
  assert.match(formatPointer(declared.repos[0]), /^purpose: Takes card payments\.$/m)
  assert.match(areasBlock([info]), /- billing — Money in and out\. Repos: pay\. — see `areas\/billing\.md`/)

  const fallback = parseAreaFile(
    "---\nrepos:\n  - name: ops\n    path: code/ops\n---\n\n# Ops\n\n<!-- note -->\n\n- a list\n\nRuns the clusters. Also more.\n",
    "ops",
    "areas/ops.md",
    cfg,
  )
  assert.equal(fallback.ok, true)
  assert.equal(fallback.summary, "Runs the clusters.")
  assert.equal(firstSentence("# Only a heading\n"), undefined)
  assert.equal(firstSentence("x".repeat(300)).length, 200)
})

test("clone reports repos with no purpose", async () => {
  const report = {
    target: "",
    results: [{ name: "app", area: "billing", path: "repos/app", status: "present", noPurpose: true }],
    issues: [],
    duplicates: [],
  }
  const text = formatCloneReport(report, resolveConfig({}))
  assert.match(text, /No purpose: line yet: app\./)
})

test("/chief-init asks for a summary on an area that has none", async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "chief-init-summary-")))
  await writeFile(path.join(dir, "opencode.jsonc"), "{}\n")
  await mkdir(path.join(dir, "areas"), { recursive: true })
  await writeFile(path.join(dir, "areas/ops.md"), "---\nrepos:\n  - name: ops\n    path: code/ops\n---\n\n# Ops\n")
  await writeFile(
    path.join(dir, "areas/web.md"),
    "---\nsummary: The public site.\nrepos:\n  - name: web\n    path: code/web\n---\n\n# Web\n",
  )
  const cfg = resolveConfig({})
  const out = formatInit(await ensureHome(dir, openStore(dir, stateDirOf(cfg)), cfg))
  assert.match(out, /No summary yet for area ops\./)
  assert.match(await readFile(path.join(dir, "AGENTS.md"), "utf8"), /- web — The public site\. Repos: web\./)
})

test("areasBlock lists keywords, repo names and a deployed-by block, and omits only Keywords when absent", async () => {
  const { areasBlock } = await import("../src/init/ensure.ts")
  const rich = { name: "andromeda", file: "areas/andromeda.md", summary: "Platform.", keywords: ["k8s", "eks"], repos: [{ name: "x", deployedBy: "argo" }, { name: "y" }] }
  const plain = { name: "old", file: "areas/old.md", summary: "Old.", repos: [{ name: "z" }] }
  const out = areasBlock([rich, plain])
  assert.match(out, /- andromeda — Platform\. Keywords: k8s, eks\. Repos: x, y\. — see `areas\/andromeda\.md`/)
  assert.match(out, /- old — Old\. Repos: z\. — see `areas\/old\.md`/)
  assert.match(out, /Deployed by:\n- x \(andromeda\) — argo\n/)
  assert.ok(!areasBlock([plain]).includes("Deployed by"))
})

test("repo_clone puts a clone exactly where the area path says, even outside the home repo, and refuses a missing path", async () => {
  const h = await setup()
  const app = await bareRepo(h.remotes, "app")
  const out = await realpath(await mkdtemp(path.join(tmpdir(), "chief-clone-out-")))
  await h.put("areas/billing.md", area([{ name: "app", path: path.join(out, "deep/app"), clone: app }]))
  const report = await cloneRepos(h.cfg, h.store)
  assert.equal(report.results[0].status, "cloned")
  assert.equal(await exists(path.join(out, "deep/app/.git")), true)
  await h.put("areas/billing.md", "---\nrepos:\n  - name: app\n    clone: " + app + "\n---\n\n# Billing\n")
  const bad = await cloneRepos(h.cfg, h.store)
  assert.deepEqual(bad.results, [])
  assert.match(formatCloneReport(bad, h.cfg), /repos\[0\]\.path/)
})
