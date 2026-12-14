// Post-worktree dependency install: lockfile detection, settings.install, pass/fail on the task.
// Stub host only — no OpenCode server, no model, no SQLite, no routing log.
import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { detectInstallCommand, installInWorktree, installLine } from "../src/store/install.ts"
import { fullHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

function areaMarkdown(repos, { title = "Billing", prose = "Repos in this area.\n" } = {}) {
  const lines = ["---", "repos:"]
  for (const repo of repos) {
    lines.push(`  - name: ${repo.name}`)
    if (repo.path) lines.push(`    path: ${repo.path}`)
    if (repo.clone) lines.push(`    clone: ${repo.clone}`)
    if (repo.branch) lines.push(`    branch: ${repo.branch}`)
    if (repo.notes) lines.push(`    notes: ${repo.notes}`)
    if (repo.branchTemplate || repo.install) {
      lines.push("    settings:")
      if (repo.branchTemplate) lines.push(`      branchTemplate: ${repo.branchTemplate}`)
      if (repo.install) lines.push(`      install: ${repo.install}`)
    }
  }
  lines.push("---", "", `# ${title}`, "", prose)
  return lines.join("\n")
}

async function scratchDir() {
  return mkdtemp(path.join(tmpdir(), "chief-install-"))
}

test("detectInstallCommand prefers settings.install over lockfiles", async () => {
  const dir = await scratchDir()
  await writeFile(path.join(dir, "package-lock.json"), "{}\n")
  assert.equal(await detectInstallCommand(dir, "npm run bootstrap"), "npm run bootstrap")
  assert.equal(await detectInstallCommand(dir), "npm ci")
})

test("detectInstallCommand recognises common lockfiles in priority order", async () => {
  const cases = [
    ["bun.lock", "bun install"],
    ["pnpm-lock.yaml", "pnpm install"],
    ["yarn.lock", "yarn install"],
    ["package-lock.json", "npm ci"],
    ["Cargo.toml", "cargo fetch"],
    ["go.mod", "go mod download"],
    ["pyproject.toml", "pip install -e ."],
    ["requirements.txt", "pip install -r requirements.txt"],
  ]
  for (const [file, command] of cases) {
    const dir = await scratchDir()
    await writeFile(path.join(dir, file), "x\n")
    assert.equal(await detectInstallCommand(dir), command, file)
  }
  const empty = await scratchDir()
  assert.equal(await detectInstallCommand(empty), undefined)
})

test("installInWorktree records pass, fail and skipped", async () => {
  const dir = await scratchDir()
  const pass = await installInWorktree({ cwd: dir, command: "true" })
  assert.equal(pass.status, "pass")
  assert.equal(pass.command, "true")
  assert.match(installLine(pass), /Install: pass/)

  const fail = await installInWorktree({ cwd: dir, command: "false" })
  assert.equal(fail.status, "fail")
  assert.equal(fail.command, "false")
  assert.match(installLine(fail), /Install: fail/)

  const skipped = await installInWorktree({ cwd: dir })
  assert.equal(skipped.status, "skipped")
  assert.match(installLine(skipped), /Install: skipped/)
})

test("installDeps is off by default and does not run an install", async () => {
  const h = await fullHost()
  assert.match(await h.worktree({ task: "T-1", repo: "app" }), /Recorded\./)
  assert.doesNotMatch(await h.worktree({ task: "T-1", repo: "app" }), /Install:/)
  const task = await h.taskFile("T-1")
  assert.doesNotMatch(task, /^install:/m)
})

test("installDeps runs settings.install and records pass on the task", async () => {
  const h = await fullHost({ installDeps: true })
  await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n")
  await h.put(
    "areas/billing.md",
    areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/app.git", install: "true" }]),
  )
  const out = await h.worktree({ task: "T-1", repo: "app" })
  assert.match(out, /Install: pass \(true\)\./)
  const task = await h.taskFile("T-1")
  assert.match(task, /^install: pass$/m)
  assert.match(task, /^install_command: true$/m)
})

test("a failed install is recorded and refuses implement until task_worktree retries", async () => {
  const h = await fullHost({ installDeps: true })
  await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n")
  await h.put(
    "areas/billing.md",
    areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/app.git", install: "false" }]),
  )
  const out = await h.worktree({ task: "T-1", repo: "app" })
  assert.match(out, /Install: fail \(false\)\./)
  assert.match(out, /\[impl\/\*\] and \[review\] will be refused/)
  assert.match(await h.taskFile("T-1"), /^install: fail$/m)

  await h.size({ task: "T-1", paths: [h.invoice] })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1")
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /Dependency install for T-1 failed \(false\)[\s\S]*call task_worktree again/,
  )

  // Fix the area command and retry: prior fail is overwritten on a successful install.
  await h.put(
    "areas/billing.md",
    areaMarkdown([{ name: "app", path: "repos/app", clone: "file:///tmp/app.git", install: "true" }]),
  )
  assert.match(await h.worktree({ task: "T-1", repo: "app" }), /Install: pass \(true\)\./)
  assert.match(await h.taskFile("T-1"), /^install: pass$/m)
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.match(sent.prompt, /Worktree:/)
})

test("installDeps with no command skips and still allows implement", async () => {
  const h = await fullHost({ installDeps: true })
  const out = await h.worktree({ task: "T-1", repo: "app" })
  assert.match(out, /Install: skipped/)
  assert.match(await h.taskFile("T-1"), /^install: skipped$/m)

  await h.size({ task: "T-1", paths: [h.invoice] })
  await h.rate({ task: "T-1", files: [h.invoice], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1")
  const sent = await h.delegate("worker", "[impl/low] T-1 x")
  assert.match(sent.prompt, /Worktree:/)
})

test("lockfile detection chooses npm ci when package-lock.json is present", async () => {
  const h = await fullHost({ installDeps: false })
  await h.worktree({ task: "T-9", repo: "app" })
  const wt = path.join(h.home, "repos/app.wt/T-9")
  // Worktrees check out the committed tree; add the lockfile in the worktree itself.
  await writeFile(path.join(wt, "package-lock.json"), "{}\n")
  assert.equal(await detectInstallCommand(wt), "npm ci")
  const ran = []
  const result = await installInWorktree({
    cwd: wt,
    run: async (cwd, command) => {
      ran.push({ cwd, command })
      return { code: 0, stdout: "ok", stderr: "" }
    },
  })
  assert.deepEqual(ran, [{ cwd: wt, command: "npm ci" }])
  assert.equal(result.status, "pass")
})

test("chief prompt mentions installDeps when it is on", async () => {
  const off = await fullHost({ installDeps: false, discoverAgents: false })
  assert.doesNotMatch(off.agents.chief.system, /installDeps/)
  const on = await fullHost({ installDeps: true, discoverAgents: false })
  assert.match(on.agents.chief.system, /installDeps/)
  assert.match(on.agents.chief.system, /settings\.install/)
})
