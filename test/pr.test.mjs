import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import {
  assertSafePushArgs,
  forgeOf,
  formatPr,
  pullRequestCreateUrl,
  refuseDefaultBranch,
  remoteHost,
  runTaskPr,
  scaffoldPrBody,
} from "../src/tools/pr.ts";
import { git as realGit, openStore } from "../src/store/paths.ts";
import { upsertTask } from "./folder-fixture.mjs";
import { fullHost } from "./harness.mjs";

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

test("assertSafePushArgs refuses force-push forms", () => {
  assert.doesNotThrow(() =>
    assertSafePushArgs(["push", "-u", "origin", "HEAD"]),
  );
  assert.throws(
    () => assertSafePushArgs(["push", "--force", "origin", "HEAD"]),
    /never force-pushes/,
  );
  assert.throws(
    () => assertSafePushArgs(["push", "-f", "origin", "x"]),
    /never force-pushes/,
  );
  assert.throws(
    () => assertSafePushArgs(["push", "--force-with-lease", "origin", "x"]),
    /never force-pushes/,
  );
  assert.throws(
    () => assertSafePushArgs(["push", "origin", "+main"]),
    /never force-pushes/,
  );
});

test("refuseDefaultBranch blocks main and master", () => {
  assert.throws(() => refuseDefaultBranch("main"), /default branch/);
  assert.throws(() => refuseDefaultBranch("master"), /default branch/);
  assert.doesNotThrow(() => refuseDefaultBranch("task/billing-fix"));
});

test("scaffoldPrBody emits Matt-style Summary, Evidence and Merge Danger", () => {
  const body = scaffoldPrBody({
    task: {
      task: "billing-fix",
      status: "done",
      verify: "pass",
      branch: "task/billing-fix",
      updated: "",
      body: "",
    },
    docText:
      "Problem: round cents\nSolution: billing only\nAC: half-up\nDone when: `npm test`\n",
    report: "status: done\nRounded invoice totals.\n",
    paths: ["src/billing/invoice.ts"],
  });
  assert.match(body, /^## Summary/m);
  assert.match(body, /^## Evidence/m);
  assert.match(body, /^## Merge Danger/m);
  assert.match(body, /\*\*Door:\*\* two-way/);
  assert.match(body, /src\/billing\/invoice\.ts/);
  assert.doesNotMatch(body, /^This PR/m);
});

test("task_pr dryRun writes a draft and lists commands without pushing", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-1",
    "# T-1 Round\nProblem: round\nSolution: billing\nDone when: `npm test`\nAC: half-up\n",
  );
  await h.worktree({ task: "T-1", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-1");
  await writeFile(path.join(tree, "note.txt"), "work\n");
  git(tree, "add", "note.txt");
  git(tree, "commit", "-q", "-m", "work");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-1", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const ran = [];
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-1", dryRun: true },
    {
      which: async () => undefined,
      run: async (command, args, cwd) => {
        ran.push({ command, args: [...args], cwd });
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(result.mode, "dry-run");
  assert.equal(ran.length, 0);
  assert.match(result.body, /## Summary/);
  const draft = await readFile(await h.located("reports/T-1-pr-draft.md"), "utf8");
  assert.match(draft, /Round|T-1/);
  assert.match(formatPr(result), /dry-run/);
});

test("task_pr refuses dirty trees, default branch, pending findings and failed verify", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc("T-2");
  await h.worktree({ task: "T-2", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-2");
  await writeFile(path.join(tree, "x.txt"), "x\n");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-2", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });
  await assert.rejects(
    runTaskPr(
      { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
      store,
      { task: "T-2", dryRun: true },
    ),
    /uncommitted changes/,
  );
  git(tree, "add", "x.txt");
  git(tree, "commit", "-q", "-m", "x");
  await upsertTask(store, "T-2", { findings: "pending" });
  await assert.rejects(
    runTaskPr(
      { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
      store,
      { task: "T-2", dryRun: true },
    ),
    /Findings.*pending/,
  );
  await upsertTask(store, "T-2", { findings: "none", verify: "fail" });
  await assert.rejects(
    runTaskPr(
      { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
      store,
      { task: "T-2", dryRun: true },
    ),
    /needs a passing task_verify/,
  );
  await upsertTask(store, "T-2", {
    verify: "pass",
    review: undefined,
  });
  await assert.rejects(
    runTaskPr(
      { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
      store,
      { task: "T-2", dryRun: true },
    ),
    /needs a finished review/,
  );
});

test("task_pr pushes and creates a draft PR, never force-pushing", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-3",
    "# T-3 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-3", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-3");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-3", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const ran = [];
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-3" },
    {
      which: async () => "/usr/bin/gh",
      run: async (command, args, cwd) => {
        ran.push({ command, args: [...args], cwd });
        if (command === "git" && args.includes("push")) {
          assert.ok(!args.includes("--force") && !args.includes("-f"));
          return { code: 0, stdout: "ok\n", stderr: "" };
        }
        if (args[0] === "pr" && args[1] === "view") {
          return { code: 1, stdout: "", stderr: "no pr" };
        }
        if (args[0] === "pr" && args[1] === "create") {
          assert.ok(args.includes("--draft"));
          assert.ok(args.includes("--title"));
          return {
            code: 0,
            stdout: "https://github.com/org/app/pull/42\n",
            stderr: "",
          };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
      now: () => "2026-04-02T00:00:00.000Z",
    },
  );
  assert.equal(result.mode, "created");
  assert.equal(result.prUrl, "https://github.com/org/app/pull/42");
  assert.equal(result.prNumber, 42);
  assert.equal(result.draft, true);
  const file = await readFile(await h.located("tasks/T-3.md"), "utf8");
  assert.match(file, /^pr_url: https:\/\/github.com\/org\/app\/pull\/42$/m);
  assert.match(file, /^pr_number: 42$/m);
  assert.match(file, /^pr_draft: true$/m);
  assert.match(file, /^branch_pushed: true$/m);
  assert.match(file, /^status: done$/m);
  assert.match(
    formatPr(result),
    /The task stays open until the branch is merged\. Then call task_close\./,
  );
  assert.ok(
    ran.some((item) => item.command === "git" && item.args.includes("push")),
  );
});

test("task_pr ask path prompts and respects denial; missing gh yields body-only after push", async () => {
  const h = await fullHost({ prPush: "ask" });
  await h.doc("T-4");
  await h.worktree({ task: "T-4", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-4");
  await writeFile(path.join(tree, "a.txt"), "a\n");
  git(tree, "add", "a.txt");
  git(tree, "commit", "-q", "-m", "a");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-4", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  await assert.rejects(
    runTaskPr(
      { prPush: "ask", prDraft: true, prCloses: false, statusBase: "main" },
      store,
      { task: "T-4" },
      {
        ask: async () => {
          throw new Error("Permission denied by user");
        },
        run: async () => ({ code: 0, stdout: "", stderr: "" }),
      },
    ),
    /Permission denied/,
  );

  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-4" },
    {
      which: async () => undefined,
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(result.mode, "body-only");
  assert.match(
    await readFile(await h.located("tasks/T-4.md"), "utf8"),
    /branch_pushed: true/,
  );
  assert.match(
    await readFile(await h.located("reports/T-4-pr-draft.md"), "utf8"),
    /## Summary/,
  );
});

test("task_pr tool is registered and dryRun works through the host", async () => {
  const h = await fullHost({ prPush: "allow" });
  assert.ok(h.tools.task_pr);
  await h.doc("T-5");
  await h.worktree({ task: "T-5", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-5");
  await writeFile(path.join(tree, "b.txt"), "b\n");
  git(tree, "add", "b.txt");
  git(tree, "commit", "-q", "-m", "b");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-5", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });
  const out = await h.tools.task_pr.execute({ task: "T-5", dryRun: true });
  assert.match(out.content, /PR \(dry-run\): T-5/);
});

test("task_pr dryRun without a context sessionID still returns a body", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-6",
    "# T-6 Body\nProblem: body\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-6", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-6");
  await writeFile(path.join(tree, "c.txt"), "c\n");
  git(tree, "add", "c.txt");
  git(tree, "commit", "-q", "-m", "c");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-6", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
    session: "ses_bound",
    sessionKey: "ope-sprint",
  });
  const missing = await h.tools.task_pr.execute(
    { task: "T-6", dryRun: true },
    {},
  );
  assert.match(missing.content, /PR \(dry-run\): T-6/);
  assert.match(missing.content, /## Summary/);
  const explicit = await h.tools.task_pr.execute(
    { task: "T-6", dryRun: true, session: "ses_explicit" },
    {},
  );
  assert.match(explicit.content, /PR \(dry-run\): T-6/);
});

test("task_pr ask uses a ses-prefixed session, falling back to the bound session", async () => {
  const h = await fullHost({ prPush: "ask" });
  await h.doc("T-7");
  await h.worktree({ task: "T-7", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-7");
  await writeFile(path.join(tree, "d.txt"), "d\n");
  git(tree, "add", "d.txt");
  git(tree, "commit", "-q", "-m", "d");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-7", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
    session: "ses_bound",
  });
  h.world.askDenied = true;
  await assert.rejects(
    () => h.tools.task_pr.execute({ task: "T-7" }, { sessionID: "ses_chief" }),
    /Permission denied/,
  );
  assert.equal(h.world.asks.at(-1)?.sessionID, "ses_chief");
  await assert.rejects(
    () => h.tools.task_pr.execute({ task: "T-7" }, {}),
    /Permission denied/,
  );
  assert.equal(h.world.asks.at(-1)?.sessionID, "ses_bound");
});

test("origin host decides the forge and the create link", () => {
  assert.equal(remoteHost("git@github.com:org/app.git"), "github.com");
  assert.equal(forgeOf("https://github.com/org/app.git"), "github");
  assert.equal(
    forgeOf("https://nn-cio@dev.azure.com/nn-cio/dai/_git/dashboards"),
    "azure",
  );
  assert.equal(
    forgeOf("git@ssh.dev.azure.com:v3/nn-cio/dai/dashboards"),
    "azure",
  );
  assert.equal(forgeOf("https://gitlab.com/group/app.git"), "gitlab");
  assert.equal(forgeOf("git@bitbucket.org:team/app.git"), "bitbucket");
  assert.equal(forgeOf("/tmp/remotes/app.git"), "other");
  assert.match(
    pullRequestCreateUrl(
      "https://dev.azure.com/nn-cio/dai/_git/dashboards",
      "task/T-9",
      "main",
    ),
    /^https:\/\/dev\.azure\.com\/nn-cio\/dai\/_git\/dashboards\/pullrequestcreate\?/,
  );
  assert.match(
    pullRequestCreateUrl("git@gitlab.com:group/app.git", "task/T-9", "main"),
    /merge_requests\/new/,
  );
  assert.equal(
    pullRequestCreateUrl("https://github.com/org/app.git", "task/T-9", "main"),
    "",
  );
  assert.doesNotMatch(
    pullRequestCreateUrl("git@gitlab.com:group/app.git", "task/T-9", "main", {
      title: "Ship",
      draft: false,
    }),
    /Draft/,
  );
  assert.match(
    pullRequestCreateUrl("git@gitlab.com:group/app.git", "task/T-9", "main", {
      title: "Ship",
      draft: true,
    }),
    /merge_request\[title\]=Draft%3A%20Ship/,
  );
});

test("task_pr creates a ready-for-review GitHub PR by default", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-12",
    "# T-12 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-12", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-12");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-12", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const result = await runTaskPr(
    { prPush: "allow", prDraft: false, prCloses: false, statusBase: "main" },
    store,
    { task: "T-12" },
    {
      which: async () => "/usr/bin/gh",
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (args[0] === "pr" && args[1] === "view")
          return { code: 1, stdout: "", stderr: "no pr" };
        if (args[0] === "pr" && args[1] === "create") {
          assert.equal(args.includes("--draft"), false);
          return {
            code: 0,
            stdout: "https://github.com/org/app/pull/43\n",
            stderr: "",
          };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(result.mode, "created");
  assert.equal(result.draft, false);
  assert.match(formatPr(result), /\(ready\)/);
  const file = await readFile(await h.located("tasks/T-12.md"), "utf8");
  assert.match(file, /^pr_draft: false$/m);
});

test("ready keeps a GitHub PR ready when prDraft is true", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-13",
    "# T-13 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-13", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-13");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-13", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-13", ready: true },
    {
      which: async () => "/usr/bin/gh",
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (args[0] === "pr" && args[1] === "view")
          return { code: 1, stdout: "", stderr: "no pr" };
        if (args[0] === "pr" && args[1] === "create") {
          assert.equal(args.includes("--draft"), false);
          return {
            code: 0,
            stdout: "https://github.com/org/app/pull/44\n",
            stderr: "",
          };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(result.draft, false);
});

test("task_pr uses az without draft by default", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-14",
    "# T-14 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-14", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-14");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-14", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const result = await runTaskPr(
    { prPush: "allow", prDraft: false, prCloses: false, statusBase: "main" },
    store,
    { task: "T-14" },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url") {
          return "https://dev.azure.com/nn-cio/dai/_git/dashboards";
        }
        return realGit(cwd, ...args);
      },
      which: async (command) => (command === "az" ? "/usr/bin/az" : undefined),
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (path.basename(command) === "az" && args[1] === "show") {
          return {
            code: 0,
            stdout: JSON.stringify({ name: "dashboards" }),
            stderr: "",
          };
        }
        if (path.basename(command) === "az" && args[2] === "list")
          return { code: 0, stdout: "[]", stderr: "" };
        if (path.basename(command) === "az" && args[2] === "create") {
          const draftAt = args.indexOf("--draft");
          assert.equal(args[draftAt + 1], "false");
          return {
            code: 0,
            stdout: JSON.stringify({
              pullRequestId: 18,
              isDraft: false,
              repository: {
                webUrl: "https://dev.azure.com/nn-cio/dai/_git/dashboards",
              },
            }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: `unexpected ${command}` };
      },
    },
  );
  assert.equal(result.mode, "created");
  assert.equal(result.draft, false);
  assert.match(result.notes.join("\n"), /Opened PR /);
});

test("task_pr uses glab without --draft by default, and with --draft when prDraft is true", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-15",
    "# T-15 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-15", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-15");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-15", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const gitlab = {
    git: async (cwd, ...args) => {
      if (args[0] === "remote" && args[1] === "get-url")
        return "https://gitlab.com/group/app.git";
      return realGit(cwd, ...args);
    },
    which: async (command) =>
      command === "glab" ? "/usr/bin/glab" : undefined,
  };

  const ready = await runTaskPr(
    { prPush: "allow", prDraft: false, prCloses: false, statusBase: "main" },
    store,
    { task: "T-15" },
    {
      ...gitlab,
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (path.basename(command) === "glab" && args[0] === "repo") {
          return {
            code: 0,
            stdout: JSON.stringify({ path_with_namespace: "group/app" }),
            stderr: "",
          };
        }
        if (
          path.basename(command) === "glab" &&
          args[0] === "mr" &&
          args[1] === "list"
        ) {
          return { code: 0, stdout: "[]", stderr: "" };
        }
        if (
          path.basename(command) === "glab" &&
          args[0] === "mr" &&
          args[1] === "create"
        ) {
          assert.equal(args.includes("--draft"), false);
          return {
            code: 0,
            stdout: "https://gitlab.com/group/app/-/merge_requests/9\n",
            stderr: "",
          };
        }
        return {
          code: 1,
          stdout: "",
          stderr: `unexpected ${command} ${args.join(" ")}`,
        };
      },
    },
  );
  assert.equal(ready.mode, "created");
  assert.equal(ready.draft, false);

  await upsertTask(store, "T-15", {
    prUrl: undefined,
    prNumber: undefined,
    prDraft: undefined,
  });
  const drafted = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-15" },
    {
      ...gitlab,
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (path.basename(command) === "glab" && args[0] === "repo") {
          return {
            code: 0,
            stdout: JSON.stringify({ path_with_namespace: "group/app" }),
            stderr: "",
          };
        }
        if (
          path.basename(command) === "glab" &&
          args[0] === "mr" &&
          args[1] === "list"
        ) {
          return { code: 0, stdout: "[]", stderr: "" };
        }
        if (
          path.basename(command) === "glab" &&
          args[0] === "mr" &&
          args[1] === "create"
        ) {
          assert.ok(args.includes("--draft"));
          return {
            code: 0,
            stdout: "https://gitlab.com/group/app/-/merge_requests/10\n",
            stderr: "",
          };
        }
        return {
          code: 1,
          stdout: "",
          stderr: `unexpected ${command} ${args.join(" ")}`,
        };
      },
    },
  );
  assert.equal(drafted.mode, "created");
  assert.equal(drafted.draft, true);
});

test("task_pr body-only fallback stays ready unless prDraft is true", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-16",
    "# T-16 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-16", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-16");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-16", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const ready = await runTaskPr(
    { prPush: "allow", prDraft: false, prCloses: false, statusBase: "main" },
    store,
    { task: "T-16" },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url")
          return "https://gitlab.com/group/app.git";
        return realGit(cwd, ...args);
      },
      which: async () => undefined,
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(ready.mode, "body-only");
  assert.equal(ready.draft, false);
  assert.doesNotMatch(ready.commands.join("\n"), /Draft/);

  await upsertTask(store, "T-16", { prUrl: undefined });
  const drafted = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-16", dryRun: true },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url")
          return "https://gitlab.com/group/app.git";
        return realGit(cwd, ...args);
      },
      which: async () => undefined,
      run: async () => ({ code: 1, stdout: "", stderr: "no tool" }),
    },
  );
  assert.equal(drafted.mode, "dry-run");
  assert.equal(drafted.draft, true);
  assert.match(drafted.commands.join("\n"), /Draft/);
});

test("task_pr on Azure DevOps pushes and does not call gh", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-9",
    "# T-9 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-9", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-9");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-9", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const ran = [];
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-9" },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url") {
          return "https://dev.azure.com/nn-cio/dai/_git/dashboards";
        }
        return realGit(cwd, ...args);
      },
      which: async (command) =>
        command === "gh" || command === "az" || command === "glab"
          ? `/usr/bin/${command}`
          : undefined,
      run: async (command, args, cwd) => {
        ran.push({ command, args: [...args], cwd });
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (["az", "gh", "glab"].includes(path.basename(command)))
          return { code: 1, stdout: "", stderr: "cannot see remote" };
        throw new Error(`unexpected ${command} ${args.join(" ")}`);
      },
    },
  );
  assert.equal(result.mode, "body-only");
  assert.equal(result.prUrl, undefined);
  assert.match(result.notes.join("\n"), /origin is azure/);
  assert.match(result.notes.join("\n"), /pullrequestcreate/);
  assert.ok(
    ran.some(
      (item) =>
        path.basename(item.command) === "az" &&
        item.args[0] === "repos" &&
        item.args[1] === "show",
    ),
  );
  assert.equal(
    ran.some(
      (item) => path.basename(item.command) === "gh" && item.args[0] === "pr",
    ),
    false,
  );
  assert.doesNotMatch(result.commands.join("\n"), /gh pr create/);
  assert.match(
    await readFile(await h.located("reports/T-9-pr-draft.md"), "utf8"),
    /## Summary/,
  );
  assert.match(
    await readFile(await h.located("tasks/T-9.md"), "utf8"),
    /^branch_pushed: true$/m,
  );
});

test("task_pr uses az when that tool can see an Azure DevOps remote", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-10",
    "# T-10 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-10", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-10");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-10", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-10" },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url") {
          return "https://dev.azure.com/nn-cio/dai/_git/dashboards";
        }
        return realGit(cwd, ...args);
      },
      which: async (command) => (command === "az" ? "/usr/bin/az" : undefined),
      run: async (command, args) => {
        if (command === "git" && args.includes("push"))
          return { code: 0, stdout: "ok\n", stderr: "" };
        if (path.basename(command) === "az" && args[1] === "show") {
          return {
            code: 0,
            stdout: JSON.stringify({ name: "dashboards" }),
            stderr: "",
          };
        }
        if (path.basename(command) === "az" && args[2] === "list")
          return { code: 0, stdout: "[]", stderr: "" };
        if (path.basename(command) === "az" && args[2] === "create") {
          assert.ok(args.includes("--draft"));
          return {
            code: 0,
            stdout: JSON.stringify({
              pullRequestId: 17,
              isDraft: true,
              repository: {
                webUrl: "https://dev.azure.com/nn-cio/dai/_git/dashboards",
              },
            }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: `unexpected ${command}` };
      },
      now: () => "2026-04-02T00:00:00.000Z",
    },
  );
  assert.equal(result.mode, "created");
  assert.equal(
    result.prUrl,
    "https://dev.azure.com/nn-cio/dai/_git/dashboards/pullrequest/17",
  );
  assert.equal(result.prNumber, 17);
  assert.match(result.notes.join("\n"), /Pull request tool: az/);
});

test("a custom host uses gh when gh can see the remote", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc("T-11");
  await h.worktree({ task: "T-11", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-11");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-11", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });
  const result = await runTaskPr(
    { prPush: "allow", prDraft: true, prCloses: false, statusBase: "main" },
    store,
    { task: "T-11", dryRun: true },
    {
      git: async (cwd, ...args) => {
        if (args[0] === "remote" && args[1] === "get-url")
          return "https://git.example.test/org/app.git";
        return realGit(cwd, ...args);
      },
      which: async (command) => (command === "gh" ? "/usr/bin/gh" : undefined),
      run: async (command, args) => {
        if (path.basename(command) === "gh" && args[0] === "repo") {
          return {
            code: 0,
            stdout: JSON.stringify({ url: "https://git.example.test/org/app" }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "no" };
      },
    },
  );
  assert.equal(result.mode, "dry-run");
  assert.match(result.commands.join("\n"), /gh pr create/);
  assert.match(result.notes.join("\n"), /Pull request tool: gh/);
});

test("global push deny still blocks shell git push while task_pr can run dryRun", async () => {
  const h = await fullHost({ push: "deny", prPush: "allow" });
  await assert.rejects(
    h.use(
      h.at,
      "anyone",
      "shell",
      { command: "git push origin HEAD" },
      "chief",
    ),
    /Pushing is left to the user/,
  );
});

test("a blocked pr-creator report leaves a finished task done and task_pr proceeds", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc(
    "T-6",
    "# T-6 Ship\nProblem: ship\nSolution: app\nDone when: `npm test`\n",
  );
  await h.worktree({ task: "T-6", repo: "app" });
  const tree = path.join(h.home, "worktrees/app/T-6");
  await writeFile(path.join(tree, "ship.txt"), "ok\n");
  git(tree, "add", "ship.txt");
  git(tree, "commit", "-q", "-m", "ship");
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-6", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });

  const child = await h.start(
    await h.delegate("pr-creator", "[pr] T-6 open the pull request"),
  );
  assert.match(await h.taskFile("T-6"), /^status: done$/m);
  await h.submit(child, "T-6", "blocked", {
    summary: "Could not call task_pr.",
  });
  await h.idle(await h.boot(tree), child);

  const file = await h.taskFile("T-6");
  assert.match(file, /^status: done$/m);
  assert.match(file, /^pr_status: blocked$/m);
  assert.match(await h.status({ task: "T-6" }), /\tdone\t/);

  const out = await h.tools.task_pr.execute({ task: "T-6", dryRun: true });
  assert.match(out.content, /PR \(dry-run\): T-6/);
});

test("refuseDefaultBranch honours a configured base branch", () => {
  assert.throws(
    () => refuseDefaultBranch("develop", ["develop"]),
    /default branch "develop"/,
  );
  assert.throws(
    () =>
      refuseDefaultBranch("refs/heads/develop", ["origin/develop", "develop"]),
    /develop/,
  );
  assert.doesNotThrow(() => refuseDefaultBranch("develop"));
});

test("task_pr refuses to push a branch named after a custom statusBase", async () => {
  const h = await fullHost({ prPush: "allow" });
  await h.doc("T-3");
  await h.worktree({ task: "T-3", repo: "app", branch: "develop" });
  const store = openStore(h.home, h.stateDir);
  await upsertTask(store, "T-3", {
    status: "done",
    review: "finished",
    findings: "none",
    verify: "pass",
  });
  const ran = [];
  await assert.rejects(
    runTaskPr(
      {
        prPush: "allow",
        prDraft: true,
        prCloses: false,
        statusBase: "origin/develop",
      },
      store,
      { task: "T-3" },
      {
        which: async () => undefined,
        run: async (c, a) => (
          ran.push([c, a]),
          { code: 0, stdout: "", stderr: "" }
        ),
      },
    ),
    /default branch "develop"/,
  );
  assert.equal(ran.length, 0);
});
