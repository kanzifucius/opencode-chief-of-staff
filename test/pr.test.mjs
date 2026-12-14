import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import {
  assertSafePushArgs,
  forgeOf,
  formatPr,
  pullRequestCreateUrl,
  refuseDefaultBranch,
  remoteHost,
  runTaskPr,
  scaffoldPrBody,
} from "../src/tools/pr.ts"
import { git as realGit, openStore } from "../src/store/paths.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()
}

test("assertSafePushArgs refuses force-push forms", () => {
  assert.doesNotThrow(() => assertSafePushArgs(["push", "-u", "origin", "HEAD"]))
  assert.throws(() => assertSafePushArgs(["push", "--force", "origin", "HEAD"]), /never force-pushes/)
  assert.throws(() => assertSafePushArgs(["push", "-f", "origin", "x"]), /never force-pushes/)
  assert.throws(() => assertSafePushArgs(["push", "--force-with-lease", "origin", "x"]), /never force-pushes/)
  assert.throws(() => assertSafePushArgs(["push", "origin", "+main"]), /never force-pushes/)
})

test("refuseDefaultBranch blocks main and master", () => {
  assert.throws(() => refuseDefaultBranch("main"), /default branch/)
  assert.throws(() => refuseDefaultBranch("master"), /default branch/)
  assert.doesNotThrow(() => refuseDefaultBranch("task/billing-fix"))
})

test("scaffoldPrBody emits Matt-style Summary, Evidence and Merge Danger", () => {
  const body = scaffoldPrBody({
    task: {
      task: "billing-fix",
      status: "done",
      stakes: "high",
      verify: "pass",
      branch: "task/billing-fix",
      size: { paths: ["src/billing/invoice.ts"], load: "light", bytes: 1, tokens: 1, repos: 1, gather: "" },
      updated: "",
      body: "",
    },
    briefText: "Goal: round cents\nScope: billing only\nAC: half-up\nDone when: `npm test`\n",
    report: "status: done\nRounded invoice totals.\n",
  })
  assert.match(body, /^## Summary/m)
  assert.match(body, /^## Evidence/m)
  assert.match(body, /^## Merge Danger/m)
  assert.match(body, /\*\*Door:\*\* one-way/)
  assert.match(body, /src\/billing\/invoice\.ts/)
  assert.doesNotMatch(body, /^This PR/m)
})

test("task_pr dryRun writes a draft and lists commands without pushing", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-1", "# T-1 Round\nGoal: round\nScope: billing\nDone when: `npm test`\nAC: half-up\n")
  await h.worktree({ task: "T-1", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-1")
  await writeFile(path.join(tree, "note.txt"), "work\n")
  git(tree, "add", "note.txt")
  git(tree, "commit", "-q", "-m", "work")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-1", { status: "done", stakes: "low" })

  const ran = []
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-1", dryRun: true },
    {
      which: async () => undefined,
      run: async (command, args, cwd) => {
        ran.push({ command, args: [...args], cwd })
        return { code: 0, stdout: "", stderr: "" }
      },
    },
  )
  assert.equal(result.mode, "dry-run")
  assert.equal(ran.length, 0)
  assert.match(result.body, /## Summary/)
  const draft = await readFile(path.join(h.home, h.stateDir, "reports/T-1-pr.md"), "utf8")
  assert.match(draft, /Round|T-1/)
  assert.match(formatPr(result), /dry-run/)
})

test("task_pr refuses dirty trees, default branch, pending findings and failed verify", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-2")
  await h.worktree({ task: "T-2", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-2")
  await writeFile(path.join(tree, "x.txt"), "x\n")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-2", { status: "done" })
  await assert.rejects(
    runTaskPr({ prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" }, store, { task: "T-2", dryRun: true }),
    /uncommitted changes/,
  )
  git(tree, "add", "x.txt")
  git(tree, "commit", "-q", "-m", "x")
  await upsertTask(store, "T-2", { findings: "pending" })
  await assert.rejects(
    runTaskPr({ prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" }, store, { task: "T-2", dryRun: true }),
    /Findings.*pending/,
  )
  await upsertTask(store, "T-2", { findings: "none", stakes: "high", verify: "fail" })
  await assert.rejects(
    runTaskPr({ prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" }, store, { task: "T-2", dryRun: true }),
    /Done when: has not passed/,
  )
  await upsertTask(store, "T-2", {
    stakes: "low",
    verify: undefined,
    complexity: { level: "high", paths: [], dirs: 1, causeKnown: true, designChoice: false },
    review: undefined,
  })
  await assert.rejects(
    runTaskPr({ prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" }, store, { task: "T-2", dryRun: true }),
    /review has not finished/,
  )
})

test("task_pr pushes and creates a draft PR, never force-pushing", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-3", "# T-3 Ship\nGoal: ship\nScope: app\nDone when: `npm test`\n")
  await h.worktree({ task: "T-3", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-3")
  await writeFile(path.join(tree, "ship.txt"), "ok\n")
  git(tree, "add", "ship.txt")
  git(tree, "commit", "-q", "-m", "ship")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-3", { status: "done" })

  const ran = []
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-3" },
    {
      which: async () => "/usr/bin/gh",
      run: async (command, args, cwd) => {
        ran.push({ command, args: [...args], cwd })
        if (command === "git" && args.includes("push")) {
          assert.ok(!args.includes("--force") && !args.includes("-f"))
          return { code: 0, stdout: "ok\n", stderr: "" }
        }
        if (args[0] === "pr" && args[1] === "view") {
          return { code: 1, stdout: "", stderr: "no pr" }
        }
        if (args[0] === "pr" && args[1] === "create") {
          assert.ok(args.includes("--draft"))
          assert.ok(args.includes("--title"))
          return { code: 0, stdout: "https://github.com/org/app/pull/42\n", stderr: "" }
        }
        return { code: 0, stdout: "", stderr: "" }
      },
      now: () => "2026-04-02T00:00:00.000Z",
    },
  )
  assert.equal(result.mode, "created")
  assert.equal(result.prUrl, "https://github.com/org/app/pull/42")
  assert.equal(result.prNumber, 42)
  assert.equal(result.draft, true)
  const file = await readFile(path.join(h.home, h.stateDir, "tasks/T-3.md"), "utf8")
  assert.match(file, /^pr_url: https:\/\/github.com\/org\/app\/pull\/42$/m)
  assert.match(file, /^pr_number: 42$/m)
  assert.match(file, /^pr_draft: true$/m)
  assert.match(file, /^branch_pushed: true$/m)
  assert.ok(ran.some((item) => item.command === "git" && item.args.includes("push")))
})

test("task_pr ask path prompts and respects denial; missing gh yields body-only after push", async () => {
  const h = await fullHost({ prPush: "ask" })
  await h.brief("T-4")
  await h.worktree({ task: "T-4", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-4")
  await writeFile(path.join(tree, "a.txt"), "a\n")
  git(tree, "add", "a.txt")
  git(tree, "commit", "-q", "-m", "a")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-4", { status: "done" })

  await assert.rejects(
    runTaskPr({ prPush: "ask", prDraft: true, prCloses: false, statusBase: "main" }, store, { task: "T-4" }, {
      ask: async () => {
        throw new Error("Permission denied by user")
      },
      run: async () => ({ code: 0, stdout: "", stderr: "" }),
    }),
    /Permission denied/,
  )

  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-4" },
    {
      which: async () => undefined,
      run: async (command, args) => {
        if (command === "git" && args.includes("push")) return { code: 0, stdout: "ok\n", stderr: "" }
        return { code: 0, stdout: "", stderr: "" }
      },
    },
  )
  assert.equal(result.mode, "body-only")
  assert.match(await readFile(path.join(h.home, h.stateDir, "tasks/T-4.md"), "utf8"), /branch_pushed: true/)
  assert.match(await readFile(path.join(h.home, h.stateDir, "reports/T-4-pr.md"), "utf8"), /## Summary/)
})

test("task_pr tool is registered and dryRun works through the host", async () => {
  const h = await fullHost({ prPush: "allow" })
  assert.ok(h.tools.task_pr)
  await h.brief("T-5")
  await h.worktree({ task: "T-5", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-5")
  await writeFile(path.join(tree, "b.txt"), "b\n")
  git(tree, "add", "b.txt")
  git(tree, "commit", "-q", "-m", "b")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-5", { status: "done" })
  const out = await h.tools.task_pr.execute({ task: "T-5", dryRun: true })
  assert.match(out.content, /PR \(dry-run\): T-5/)
})

test("task_pr dryRun without a context sessionID still returns a body", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-6", "# T-6 Body\nGoal: body\nScope: app\nDone when: `npm test`\n")
  await h.worktree({ task: "T-6", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-6")
  await writeFile(path.join(tree, "c.txt"), "c\n")
  git(tree, "add", "c.txt")
  git(tree, "commit", "-q", "-m", "c")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-6", { status: "done", session: "ses_bound", briefSession: "ope-sprint" })
  const missing = await h.tools.task_pr.execute({ task: "T-6", dryRun: true }, {})
  assert.match(missing.content, /PR \(dry-run\): T-6/)
  assert.match(missing.content, /## Summary/)
  const explicit = await h.tools.task_pr.execute({ task: "T-6", dryRun: true, session: "ses_explicit" }, {})
  assert.match(explicit.content, /PR \(dry-run\): T-6/)
})

test("task_pr ask uses a ses-prefixed session, falling back to the bound session", async () => {
  const h = await fullHost({ prPush: "ask" })
  await h.brief("T-7")
  await h.worktree({ task: "T-7", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-7")
  await writeFile(path.join(tree, "d.txt"), "d\n")
  git(tree, "add", "d.txt")
  git(tree, "commit", "-q", "-m", "d")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-7", { status: "done", session: "ses_bound" })
  h.world.askDenied = true
  await assert.rejects(
    () => h.tools.task_pr.execute({ task: "T-7" }, { sessionID: "ses_chief" }),
    /Permission denied/,
  )
  assert.equal(h.world.asks.at(-1)?.sessionID, "ses_chief")
  await assert.rejects(
    () => h.tools.task_pr.execute({ task: "T-7" }, {}),
    /Permission denied/,
  )
  assert.equal(h.world.asks.at(-1)?.sessionID, "ses_bound")
})

test("origin host decides the forge and the create link", () => {
  assert.equal(remoteHost("git@github.com:org/app.git"), "github.com")
  assert.equal(forgeOf("https://github.com/org/app.git"), "github")
  assert.equal(forgeOf("https://nn-cio@dev.azure.com/nn-cio/dai/_git/dashboards"), "azure")
  assert.equal(forgeOf("git@ssh.dev.azure.com:v3/nn-cio/dai/dashboards"), "azure")
  assert.equal(forgeOf("https://gitlab.com/group/app.git"), "gitlab")
  assert.equal(forgeOf("git@bitbucket.org:team/app.git"), "bitbucket")
  assert.equal(forgeOf("/tmp/remotes/app.git"), "other")
  assert.match(
    pullRequestCreateUrl("https://dev.azure.com/nn-cio/dai/_git/dashboards", "task/T-9", "main"),
    /^https:\/\/dev\.azure\.com\/nn-cio\/dai\/_git\/dashboards\/pullrequestcreate\?/,
  )
  assert.match(
    pullRequestCreateUrl("git@gitlab.com:group/app.git", "task/T-9", "main"),
    /merge_requests\/new/,
  )
  assert.equal(pullRequestCreateUrl("https://github.com/org/app.git", "task/T-9", "main"), "")
})

test("task_pr on Azure DevOps pushes and does not call gh", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-9", "# T-9 Ship\nGoal: ship\nScope: app\nDone when: `npm test`\n")
  await h.worktree({ task: "T-9", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-9")
  await writeFile(path.join(tree, "ship.txt"), "ok\n")
  git(tree, "add", "ship.txt")
  git(tree, "commit", "-q", "-m", "ship")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-9", { status: "done" })

  const ran = []
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-9" },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url") {
          return "https://dev.azure.com/nn-cio/dai/_git/dashboards"
        }
        return realGit(cwd, ...args)
      },
      which: async (command) => (command === "gh" || command === "az" || command === "glab" ? `/usr/bin/${command}` : undefined),
      run: async (command, args, cwd) => {
        ran.push({ command, args: [...args], cwd })
        if (command === "git" && args.includes("push")) return { code: 0, stdout: "ok\n", stderr: "" }
        if (["az", "gh", "glab"].includes(path.basename(command))) return { code: 1, stdout: "", stderr: "cannot see remote" }
        throw new Error(`unexpected ${command} ${args.join(" ")}`)
      },
    },
  )
  assert.equal(result.mode, "body-only")
  assert.equal(result.prUrl, undefined)
  assert.match(result.notes.join("\n"), /origin is azure/)
  assert.match(result.notes.join("\n"), /pullrequestcreate/)
  assert.ok(ran.some((item) => path.basename(item.command) === "az" && item.args[0] === "repos" && item.args[1] === "show"))
  assert.equal(ran.some((item) => path.basename(item.command) === "gh" && item.args[0] === "pr"), false)
  assert.doesNotMatch(result.commands.join("\n"), /gh pr create/)
  assert.match(await readFile(path.join(h.home, h.stateDir, "reports/T-9-pr.md"), "utf8"), /## Summary/)
  assert.match(await readFile(path.join(h.home, h.stateDir, "tasks/T-9.md"), "utf8"), /^branch_pushed: true$/m)
})

test("task_pr uses az when that tool can see an Azure DevOps remote", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-10", "# T-10 Ship\nGoal: ship\nScope: app\nDone when: `npm test`\n")
  await h.worktree({ task: "T-10", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-10")
  await writeFile(path.join(tree, "ship.txt"), "ok\n")
  git(tree, "add", "ship.txt")
  git(tree, "commit", "-q", "-m", "ship")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-10", { status: "done" })

  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-10" },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url") {
          return "https://dev.azure.com/nn-cio/dai/_git/dashboards"
        }
        return realGit(cwd, ...args)
      },
      which: async (command) => (command === "az" ? "/usr/bin/az" : undefined),
      run: async (command, args) => {
        if (command === "git" && args.includes("push")) return { code: 0, stdout: "ok\n", stderr: "" }
        if (path.basename(command) === "az" && args[1] === "show") {
          return { code: 0, stdout: JSON.stringify({ name: "dashboards" }), stderr: "" }
        }
        if (path.basename(command) === "az" && args[2] === "list") return { code: 0, stdout: "[]", stderr: "" }
        if (path.basename(command) === "az" && args[2] === "create") {
          assert.ok(args.includes("--draft"))
          return {
            code: 0,
            stdout: JSON.stringify({
              pullRequestId: 17,
              isDraft: true,
              repository: { webUrl: "https://dev.azure.com/nn-cio/dai/_git/dashboards" },
            }),
            stderr: "",
          }
        }
        return { code: 1, stdout: "", stderr: `unexpected ${command}` }
      },
      now: () => "2026-04-02T00:00:00.000Z",
    },
  )
  assert.equal(result.mode, "created")
  assert.equal(result.prUrl, "https://dev.azure.com/nn-cio/dai/_git/dashboards/pullrequest/17")
  assert.equal(result.prNumber, 17)
  assert.match(result.notes.join("\n"), /Pull request tool: az/)
})

test("a custom host uses gh when gh can see the remote", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-11")
  await h.worktree({ task: "T-11", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-11")
  await writeFile(path.join(tree, "ship.txt"), "ok\n")
  git(tree, "add", "ship.txt")
  git(tree, "commit", "-q", "-m", "ship")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-11", { status: "done" })
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-11", dryRun: true },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url") return "https://git.example.test/org/app.git"
        return realGit(cwd, ...args)
      },
      which: async (command) => (command === "gh" ? "/usr/bin/gh" : undefined),
      run: async (command, args) => {
        if (path.basename(command) === "gh" && args[0] === "repo") {
          return { code: 0, stdout: JSON.stringify({ url: "https://git.example.test/org/app" }), stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "no" }
      },
    },
  )
  assert.equal(result.mode, "dry-run")
  assert.match(result.commands.join("\n"), /gh pr create/)
  assert.match(result.notes.join("\n"), /Pull request tool: gh/)
})

test("global push deny still blocks shell git push while task_pr can run dryRun", async () => {
  const h = await fullHost({ push: "deny", prPush: "allow" })
  await assert.rejects(h.use(h.at, "anyone", "shell", { command: "git push origin HEAD" }), /Pushing is left to the user/)
})

test("a blocked pr-creator report leaves a finished task done and task_pr proceeds", async () => {
  const h = await fullHost({ prPush: "allow" })
  await h.brief("T-6", "# T-6 Ship\nGoal: ship\nScope: app\nDone when: `npm test`\n")
  await h.worktree({ task: "T-6", repo: "app" })
  const tree = path.join(h.home, "repos/app.wt/T-6")
  await writeFile(path.join(tree, "ship.txt"), "ok\n")
  git(tree, "add", "ship.txt")
  git(tree, "commit", "-q", "-m", "ship")
  const store = openStore(h.home, h.stateDir)
  await upsertTask(store, "T-6", {
    status: "done",
    stakes: "high",
    complexity: { level: "high", paths: [], dirs: 1, causeKnown: true, designChoice: false },
    review: "finished",
    findings: "none",
    verify: "pass",
  })

  const child = await h.start(await h.delegate("pr-creator", "[pr] T-6 open the pull request"))
  assert.match(await h.taskFile("T-6"), /^status: done$/m)
  await h.putState("reports/T-6.md", "Status: blocked\nCould not call task_pr.\n")
  await h.idle(await h.boot(tree), child)

  const file = await h.taskFile("T-6")
  assert.match(file, /^status: done$/m)
  assert.match(file, /^pr_status: blocked$/m)
  assert.match(await h.status({ task: "T-6" }), /\tdone\t/)

  const out = await h.tools.task_pr.execute({ task: "T-6", dryRun: true })
  assert.match(out.content, /PR \(dry-run\): T-6/)
})
