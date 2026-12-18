// The chief of staff parts: agents, docs, worktrees, the session move and the guards.
// Driven by a stub host on real git repositories: no OpenCode server and no model.
import assert from "node:assert/strict";
import { access, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { taskRows } from "../src/tui/board.ts";
import {
  allowQuestion,
  allowReviewerReport,
  applyWorktreeLock,
  installPermissionHook,
  installQuestionHook,
  worktreeLockRules,
} from "../src/agents/lockdown.ts";
import { openStore } from "../src/store/paths.ts";
import { listTaskHistory } from "../src/store/history.ts";
import { upsertTask } from "./folder-fixture.mjs";
import { fullHost, git, PROVIDER, routingHost } from "./harness.mjs";

const exists = (p) =>
  access(p).then(
    () => true,
    () => false,
  );

function areaMarkdown(
  repos,
  { title = "Billing", prose = "Repos in this area.\n" } = {},
) {
  const lines = ["---", "repos:"];
  for (const repo of repos) {
    lines.push(`  - name: ${repo.name}`);
    if (repo.path) lines.push(`    path: ${repo.path}`);
    if (repo.clone) lines.push(`    clone: ${repo.clone}`);
    if (repo.branch) lines.push(`    branch: ${repo.branch}`);
    if (repo.purpose) lines.push(`    purpose: ${repo.purpose}`);
    if (repo.notes) lines.push(`    notes: ${repo.notes}`);
    for (const key of ["checks", "setup", "deployedBy", "release"])
      if (repo[key]) lines.push(`    ${key}: ${JSON.stringify(repo[key])}`);
    if (repo.branchTemplate || repo.install) {
      lines.push("    settings:");
      if (repo.branchTemplate)
        lines.push(`      branchTemplate: ${repo.branchTemplate}`);
      if (repo.install) lines.push(`      install: ${repo.install}`);
    }
  }
  lines.push("---", "", `# ${title}`, "", prose);
  return lines.join("\n");
}

// A task sized, rated, doced and given a worktree: ready to delegate.
async function ready(h, task = "T-1") {
  await h.doc(task);
  await h.worktree({ task, repo: "app" });
  return path.join(h.home, "worktrees/app", task);
}

test("each part can be switched off", async () => {
  const h = await routingHost();
  assert.deepEqual(Object.keys(h.tools), h.toolNames);
  assert.equal(
    (await h.delegate("worker", "[impl/normal] fix the rounding")).model,
    `${PROVIDER}/tier-mid`,
  );
  const installed = await fullHost();
  assert.deepEqual(Object.keys(installed.tools), installed.toolNames);
  assert.equal(installed.toolNames.includes("ticket_draft"), false);
  const workflow = await fullHost({ useDefaultWorkflow: true });
  assert.equal(workflow.toolNames.includes("ticket_draft"), true);
  const spec = await fullHost({ features: { spec: true } });
  assert.deepEqual(Object.keys(spec.tools), spec.toolNames);
  assert.equal(spec.toolNames.includes("spec_write"), true);
  assert.equal(spec.toolNames.includes("ticket_draft"), true);
  assert.equal(spec.toolNames.includes("ticket_approve"), true);
  assert.deepEqual(Object.keys(installed.commands).sort(), [
    "chief",
    "chief-audit",
    "chief-close",
    "chief-init",
    "profile",
  ]);
  const narrowed = await fullHost({ areas: false });
  assert.deepEqual(Object.keys(narrowed.tools), narrowed.toolNames);
  const bare = await fullHost({ sessions: false, areas: false });
  assert.deepEqual(Object.keys(bare.tools), bare.toolNames);
});

test("full host default profile routing uses the balanced worker", async () => {
  const h = await fullHost({ chiefSelfImpl: false });
  assert.deepEqual(Object.keys(h.tools), h.toolNames);
  await h.doc("T-1");
  const sent = await h.delegate("worker", "[impl/low] T-1 tidy the wiki");
  assert.equal(sent.model, `${PROVIDER}/tier-mid`);
  assert.match(sent.description, /^\[impl\] T-1/);
  assert.match(await h.taskFile("T-1"), /^tier: worker$/m);
});

test("task_worktree creates a worktree of the sub-repo with git", async () => {
  const h = await fullHost();
  const expected = path.join(h.home, "worktrees/app/T-1");
  const reply = await h.worktree({ task: "T-1", repo: "app" });
  assert.ok(
    reply.startsWith(`Worktree: ${expected} on branch task/T-1 (created).\nStarted from origin/main.\nRecorded. Every [impl/*] and [review] for T-1 will run inside it.`),
  );
  assert.match(reply, /Next: implement/);
  assert.equal(git(expected, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1");
  assert.match(git(h.app, "worktree", "list"), /worktrees\/app\/T-1/);
  assert.match(
    await h.worktree({ task: "T-1", repo: "app" }),
    /Already recorded\./,
  );
  const record = await h.getWorktree("T-1");
  assert.deepEqual(
    [record.repo, record.clone, record.path, record.branch, record.created],
    ["app", h.app, expected, "task/T-1", true],
  );
  assert.equal(record.base, "origin/main");
  assert.equal(record.baseCommit, git(h.app, "rev-parse", "origin/main"));
  const task = await h.taskFile("T-1");
  assert.ok(task.includes(`worktree: ${expected}`));
  assert.match(task, /base: origin\/main/);
  assert.match(task, new RegExp(`base_commit: ${record.baseCommit}`));
  assert.equal(await exists(h.state("routing.jsonl")), false);
  await h.worktree({
    task: "T-2",
    repo: "app",
    branch: "feat/two",
    base: "main",
  });
  assert.equal(
    git(
      path.join(h.home, "worktrees/app/T-2"),
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ),
    "feat/two",
  );
  const second = await h.getWorktree("T-2");
  assert.equal(second.base, "origin/main");
  await assert.rejects(
    h.worktree({
      task: "T-3",
      repo: "app",
      branch: "feat/three",
      base: "feat/other",
    }),
    /Worktrees always start from origin\/main/,
  );
});

test("task_worktree always starts from origin/statusBase, not a drifted local main", async () => {
  const h = await fullHost();
  const tip = git(h.app, "rev-parse", "origin/main");
  await writeFile(path.join(h.app, "local-only.txt"), "stale\n");
  git(h.app, "add", "-A");
  git(h.app, "commit", "-q", "-m", "local only on main");
  assert.notEqual(git(h.app, "rev-parse", "main"), tip);
  await h.worktree({ task: "T-1", repo: "app", base: "origin/main" });
  const worktree = path.join(h.home, "worktrees/app/T-1");
  assert.equal(git(worktree, "rev-parse", "HEAD"), tip);
  const record = await h.getWorktree("T-1");
  assert.equal(record.base, "origin/main");
  assert.equal(record.baseCommit, tip);
});

test("task_worktree adopts an existing worktree and refuses what is not one", async () => {
  const h = await fullHost();
  const mine = path.join(h.home, "worktrees/app-hotfix");
  git(h.app, "worktree", "add", "-q", "-b", "hotfix", mine);
  assert.match(
    await h.worktree({ task: "T-1", repo: "app", path: mine }),
    /on branch hotfix \(adopted\)\.\nRecorded\./,
  );
  await assert.rejects(
    h.worktree({ task: "T-2", repo: "app", path: mine }),
    /is the worktree of T-1\. One task per worktree\./,
  );
  await assert.rejects(
    h.worktree({ task: "T-1", repo: "app" }),
    /T-1 already has the worktree .*app-hotfix\. Close the task with task_close, or pass worktreeOnly/,
  );
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "missing" }),
    /No area file lists "missing"/,
  );
  await mkdir(path.join(h.home, "repos/plain"));
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "plain" }),
    /No area file lists "plain"/,
  );
  await h.put("areas/plain.md", areaMarkdown([{ name: "plain", path: "repos/plain" }, { name: "nopath", clone: "file:///nowhere" }]));
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "nopath" }),
    /No area file lists "nopath"[\s\S]*repos\[1\]\.path/,
  );
  await h.put("areas/plain.md", areaMarkdown([{ name: "plain", path: "repos/plain" }]));
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "plain" }),
    /is not a git repository of its own/,
  );
  await h.put("areas/plain.md", areaMarkdown([{ name: "gone", path: "repos/gone" }]));
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "gone" }),
    /No sub-repo at .*repos\/gone, and no clone URL/,
  );
  await assert.rejects(
    h.worktree({
      task: "T-3",
      repo: "app",
      path: path.join(h.home, "elsewhere"),
    }),
    /is outside the worktrees folder/,
  );
  const free = path.join(h.home, "worktrees/app-free");
  git(h.app, "worktree", "add", "-q", "-b", "free", free);
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "contract", path: free }),
    /is not a worktree of .*repos\/contract/,
  );
  await mkdir(path.join(h.home, "worktrees/not-a-tree"), { recursive: true });
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "app", path: path.join(h.home, "worktrees/not-a-tree") }),
    /is not the top of a git worktree/,
  );
  await assert.rejects(
    h.worktree({ task: "bad id", repo: "app" }),
    /is not a task id/,
  );
  const detached = path.join(h.home, "worktrees/app-detached");
  git(h.app, "worktree", "add", "-q", "--detach", detached);
  await assert.rejects(
    h.worktree({ task: "T-3", repo: "app", path: detached }),
    /has a detached HEAD\. Put it on a branch first: git -C .* switch -c task\/T-3/,
  );
});

test("task_close worktreeOnly removes what was created and leaves what was adopted", async () => {
  const h = await fullHost();
  const made = path.join(h.home, "worktrees/app/T-1");
  await h.worktree({ task: "T-1", repo: "app" });
  await writeFile(path.join(made, "scratch.txt"), "x");
  await assert.rejects(
    h.removeWorktree({ task: "T-1" }),
    /has uncommitted changes/,
  );
  await rm(path.join(made, "scratch.txt"));
  assert.match(
    await h.removeWorktree({ task: "T-1" }),
    /^T-1: removed .*worktrees\/app\/T-1; deleted the merged branch task\/T-1\.$/,
  );
  assert.doesNotMatch(git(h.app, "worktree", "list"), /worktrees\/app\/T-1/);
  await assert.rejects(
    h.removeWorktree({ task: "T-1" }),
    /No worktree recorded for T-1/,
  );

  await h.worktree({ task: "T-2", repo: "app" });
  const two = path.join(h.home, "worktrees/app/T-2");
  await writeFile(path.join(two, "new.ts"), "x");
  git(two, "add", "-A");
  git(two, "commit", "-q", "-m", "work");
  assert.match(
    await h.removeWorktree({ task: "T-2" }),
    /kept the branch task\/T-2: it is not merged/,
  );

  const mine = path.join(h.home, "worktrees/app-hotfix");
  git(h.app, "worktree", "add", "-q", "-b", "hotfix", mine);
  await h.worktree({ task: "T-3", repo: "app", path: mine });
  assert.match(
    await h.removeWorktree({ task: "T-3" }),
    /was adopted, not created here, so it is left in place/,
  );
  assert.match(git(h.app, "worktree", "list"), /app-hotfix/);
});

test("an implementation needs a doc and, if it touches a sub-repo, a worktree", async () => {
  const h = await fullHost();
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /incomplete \(Problem; Solution; Done when\)/,
  );
  await h.doc("T-1", "# T-1\nProblem: x\n");
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /incomplete \(Solution; Done when\)/,
  );
  await h.doc("T-1", "# T-1\nProblem: x\nSolution: x\nDone when: true\n");
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /accepted form: Done when: `npm test`/,
  );
  await h.doc("T-1");
  await h.worktree({ task: "T-1", repo: "app" });
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  const worktree = path.join(h.home, "worktrees/app/T-1");
  const lines = sent.prompt.split("\n\n");
  assert.equal(lines[3], "Area context:\n- Area: default (areas/default.md)");
  lines.splice(3, 1);
  assert.equal(lines[0], "P");
  assert.match(
    lines[1],
    /^Session: .*\.chief\/sessions\/h-doc\/spec\.md; Task: `T-1`/,
  );
  assert.equal(
    lines[2],
    `Worktree: ${worktree} on branch task/T-1. Your session has been moved there, so its AGENTS.md and skills are loaded. Work only inside it.`,
  );
  assert.match(
    lines[3],
    new RegExp(
      `^Report: write ${await h.located("reports/T-1.md")}, then reply in at most 10 lines: status`,
    ),
  );
  assert.match(lines[4], /^Ref: cos-[0-9a-f]{8}$/);
  assert.equal(lines.length, 5);
});

test("delegations carry the bound repo's area purpose and notes, and omit them without an area", async () => {
  const h = await fullHost();
  await h.doc("T-1");
  await h.worktree({ task: "T-1", repo: "app" });
  const plain = await h.delegate("worker", "[impl/low] T-1 x");
  assert.doesNotMatch(plain.prompt, /Purpose:|Notes:/);
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`);
  await h.put(
    "areas/billing.md",
    areaMarkdown([
      { name: "app", path: "repos/app", purpose: "Billing API", notes: "Deployed on dev; run make check" },
    ]),
  );
  const context = /Area context:\n- Area: billing \(.*areas\/billing\.md\)\n- Purpose: Billing API\n- Notes: Deployed on dev; run make check/;
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  assert.match(sent.prompt, context);
  for (const axis of ["spec", "standards"]) {
    const review = await h.delegate("reviewer", `[review/${axis}] T-1`);
    assert.match(review.prompt, context);
  }
  await h.put("areas/billing.md", areaMarkdown([{ name: "app", path: "repos/app" }]));
  const bare = await h.delegate("worker", "[impl/low] T-1 x");
  assert.match(bare.prompt, /- Area: billing/);
  assert.doesNotMatch(bare.prompt, /Purpose:|Notes:/);
});

test("a task with no worktree record stays in the home repo", async () => {
  const home = await fullHost();
  await home.doc("T-2");
  const sent = await home.delegate("worker", "[impl/low] T-2 tidy the wiki");
  assert.doesNotMatch(sent.prompt, /Worktree:/);
  const child = await home.start(sent);
  assert.equal(home.world.sessions[child], undefined);
  const task = await home.taskFile("T-2");
  assert.match(task, new RegExp(`session: ${child}`));
  assert.doesNotMatch(task, /^worktree:/m);
  assert.equal(await exists(home.state("routing.jsonl")), false);
});

test("a recorded worktree must still exist", async () => {
  const h = await fullHost();
  await h.doc("T-1");
  await h.worktree({ task: "T-1", repo: "app" });
  await h.delegate("worker", "[impl/low] T-1 x");
  await rm(path.join(h.home, "worktrees/app/T-1"), { recursive: true });
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /The worktree recorded for T-1 .* no longer exists/,
  );
});

test("the child is moved into its worktree before it starts", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  const child = await h.start(sent);
  assert.equal(h.world.sessions[child], worktree);
  const task = await h.taskFile("T-1");
  assert.match(task, new RegExp(`session: ${child}`));
  assert.match(task, /^label: impl$/m);
  assert.ok(task.includes(`worktree: ${worktree}`));
  await h.idle(h.at, child);
  const result = { content: "done", metadata: {} };
  await h.at.hooks["execute.after"]({
    tool: "subagent",
    status: "completed",
    id: "c1",
    sessionID: "chief",
    agent: "chief",
    messageID: "m1",
    input: sent,
    result,
  });
  assert.match(
    result.content,
    /Chief of staff: Routed \[impl\] T-1 via worker on profile balanced/,
  );
  assert.match(
    result.content,
    /Chief of staff: Bound T-1 to worktrees\/app\/T-1/,
  );
  assert.match(
    result.content,
    /Chief of staff: Locked edits to worktrees\/app\/T-1/,
  );
  assert.doesNotMatch(result.content, /mismatch/);
  assert.match(result.content, /No report file\./);
  assert.match(result.content, /\n\ndone$/);
  // A reference is used once: a second prompt carrying it moves nothing.
  h.world.sessions["other"] = "elsewhere";
  await h.at.hooks.prompt({
    sessionID: "other",
    prompt: { text: sent.prompt },
  });
  assert.equal(h.world.sessions["other"], "elsewhere");
  // A follow-up to the same child is not moved again and carries no reference.
  const again = await h.delegate("worker", "[impl/low] T-1 more", { child });
  assert.equal(again.prompt, "P");
});

test("worktree lock rules deny the home and clone, then allow the worktree", () => {
  const rules = worktreeLockRules({
    home: "/home/proj",
    worktree: "/home/proj/worktrees/app/T-1",
    clone: "/home/proj/repos/app",
  });
  assert.deepEqual(rules, [
    { action: "edit", resource: "/home/proj/**", effect: "deny" },
    { action: "edit", resource: "/home/proj", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app/**", effect: "deny" },
    { action: "edit", resource: "/home/proj/repos/app", effect: "deny" },
    {
      action: "edit",
      resource: "/home/proj/worktrees/app/T-1/**",
      effect: "allow",
    },
    {
      action: "edit",
      resource: "/home/proj/worktrees/app/T-1",
      effect: "allow",
    },
  ]);
});

test("an axis reviewer lock denies the worktree and allows only the report", () => {
  const report = "/home/proj/.chief/sessions/s/reports/T-1-standards.md";
  assert.deepEqual(
    worktreeLockRules({
      home: "/home/proj",
      worktree: "/home/proj/worktrees/app/T-1",
      clone: "/home/proj/repos/app",
      report,
    }),
    [
      { action: "edit", resource: "/home/proj/**", effect: "deny" },
      { action: "edit", resource: "/home/proj", effect: "deny" },
      { action: "edit", resource: "/home/proj/repos/app/**", effect: "deny" },
      { action: "edit", resource: "/home/proj/repos/app", effect: "deny" },
      {
        action: "edit",
        resource: "/home/proj/worktrees/app/T-1/**",
        effect: "deny",
      },
      {
        action: "edit",
        resource: "/home/proj/worktrees/app/T-1",
        effect: "deny",
      },
      { action: "edit", resource: report, effect: "allow" },
    ],
  );
});

test("a successful move locks session permissions to the worktree", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"));
  assert.equal(h.world.updates.length, 1);
  const update = h.world.updates[0];
  assert.equal(update.sessionID, child);
  assert.ok(
    update.permissions.some(
      (rule) => rule.resource === `${h.home}/**` && rule.effect === "deny",
    ),
  );
  assert.ok(
    update.permissions.some(
      (rule) => rule.resource === `${h.app}/**` && rule.effect === "deny",
    ),
  );
  assert.ok(
    update.permissions.some(
      (rule) => rule.resource === `${worktree}/**` && rule.effect === "allow",
    ),
  );
});

test("an axis reviewer may write its report and no other file", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  const child = await h.start(
    await h.delegate("reviewer", "[review/standards] T-1"),
  );
  const rules = h.world.updates.at(-1).permissions;
  const report = rules.find(
    (rule) => rule.action === "edit" && rule.effect === "allow",
  ).resource;
  assert.match(report, /reports\/T-1-standards\.md$/);
  assert.ok(
    rules.some(
      (rule) => rule.resource === `${worktree}/**` && rule.effect === "deny",
    ),
  );
  assert.equal(rules.filter((rule) => rule.effect === "allow").length, 1);
  const there = await h.boot(worktree);
  const event = {
    sessionID: child,
    agent: "reviewer",
    system: [],
    messages: [],
    tools: {
      read: {},
      write: {},
      edit: {},
      patch: {},
      apply_patch: {},
      multiedit: {},
      shell: {},
    },
    options: {},
  };
  await there.hooks.context(event);
  assert.ok(event.tools.write);
  assert.equal("edit" in event.tools, false);
  assert.equal("patch" in event.tools, false);
  assert.equal("apply_patch" in event.tools, false);
  assert.equal("multiedit" in event.tools, false);
  await there.hooks["execute.before"]({
    tool: "write",
    agent: "reviewer",
    sessionID: child,
    input: { filePath: report },
    id: "w1",
    messageID: "m1",
  });
  await assert.rejects(
    there.hooks["execute.before"]({
      tool: "write",
      agent: "reviewer",
      sessionID: child,
      input: { path: `${worktree}/src/invoice.ts` },
      id: "w2",
      messageID: "m1",
    }),
    /only use the write tool on its report/,
  );
  await assert.rejects(
    there.hooks["execute.before"]({
      tool: "edit",
      agent: "reviewer",
      sessionID: child,
      input: { path: report },
      id: "w3",
      messageID: "m1",
    }),
    /only use the write tool on its report/,
  );
  const evaluate = h.at.hooks["permission.evaluate"];
  const allowed = {
    sessionID: child,
    action: "edit",
    effect: "allow",
    resources: [report],
    message: "pending",
  };
  await evaluate(allowed);
  assert.equal(allowed.effect, "allow");
  assert.equal(allowed.message, undefined);
  const product = {
    sessionID: child,
    action: "edit",
    effect: "deny",
    resources: [`${worktree}/src/invoice.ts`],
  };
  await evaluate(product);
  assert.equal(product.effect, "deny");
});

test("a failed worktree lock fails the run closed", async () => {
  const h = await fullHost();
  await ready(h);
  h.world.updateFails = true;
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"));
  await h.idle(h.at, child);
  const result = { content: "done", metadata: {} };
  await h.at.hooks["execute.after"]({
    tool: "subagent",
    status: "completed",
    id: "c1",
    sessionID: "chief",
    agent: "chief",
    messageID: "m1",
    input: {},
    result,
  });
  assert.match(result.content, /could not lock edits to the worktree/);
});

test("a failed move does not lock permissions", async () => {
  const h = await fullHost();
  await ready(h);
  h.world.moveFails = true;
  await h.start(await h.delegate("worker", "[impl/low] T-1 x"));
  assert.equal(h.world.updates.length, 0);
});

test("missing session.update fails soft", async () => {
  assert.equal(
    await applyWorktreeLock({}, { sessionID: "s", home: "/h", worktree: "/w" }),
    "missing",
  );
});

test("session.update errors fail soft", async () => {
  assert.equal(
    await applyWorktreeLock(
      {
        session: {
          update: async () => {
            throw new Error("nope");
          },
        },
      },
      { sessionID: "s", home: "/h", worktree: "/w" },
    ),
    "skipped",
  );
});

test("a worker keeps normal shell and edit permissions", async () => {
  const h = await fullHost();
  await ready(h);
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"));
  const evaluate = h.at.hooks["permission.evaluate"];
  assert.ok(evaluate);
  const edit = {
    sessionID: child,
    action: "edit",
    effect: "allow",
    resources: ["src/a.ts"],
  };
  await evaluate(edit);
  assert.equal(edit.effect, "allow");
  assert.equal(edit.message, undefined);
  const shell = {
    sessionID: child,
    action: "shell",
    effect: "allow",
    resources: ["npm test"],
  };
  await evaluate(shell);
  assert.equal(shell.effect, "allow");
  assert.equal(shell.message, undefined);
});

test("a question permission ask is allowed, including when worktrees are off", async () => {
  const h = await fullHost();
  const ask = {
    sessionID: "ses",
    action: "question",
    effect: "ask",
    resources: ["*"],
  };
  await h.at.hooks["permission.evaluate"](ask);
  assert.equal(ask.effect, "allow");
  const denied = {
    sessionID: "ses",
    action: "question",
    effect: "deny",
    resources: ["*"],
  };
  await h.at.hooks["permission.evaluate"](denied);
  assert.equal(denied.effect, "deny");
  const edit = {
    sessionID: "ses",
    action: "edit",
    effect: "ask",
    resources: ["src/a.ts"],
  };
  await h.at.hooks["permission.evaluate"](edit);
  assert.equal(edit.effect, "ask");
  const off = await fullHost({ worktrees: false });
  const again = {
    sessionID: "ses",
    action: "question",
    effect: "ask",
    resources: ["*"],
  };
  await off.at.hooks["permission.evaluate"](again);
  assert.equal(again.effect, "allow");
  allowQuestion(denied);
  assert.equal(denied.effect, "deny");
  const report = {
    sessionID: "ses",
    action: "edit",
    effect: "ask",
    resources: ["/tmp/reports/T-1-standards.md"],
    message: "approve this edit",
  };
  allowReviewerReport(report, "/tmp/reports/T-1-standards.md");
  assert.equal(report.effect, "allow");
  assert.equal(report.message, undefined);
  const other = {
    sessionID: "ses",
    action: "edit",
    effect: "ask",
    resources: ["src/a.ts"],
  };
  allowReviewerReport(other, "/tmp/reports/T-1-standards.md");
  assert.equal(other.effect, "ask");
  const deniedEdit = {
    sessionID: "ses",
    action: "edit",
    effect: "deny",
    resources: ["/tmp/reports/T-1-standards.md"],
  };
  allowReviewerReport(deniedEdit, "/tmp/reports/T-1-standards.md");
  assert.equal(deniedEdit.effect, "deny");
  assert.equal(await installQuestionHook({}), "missing");
});

test("missing permission.hook fails soft", async () => {
  assert.equal(
    await installPermissionHook({}, async () => undefined),
    "missing",
  );
  assert.equal(
    await installPermissionHook(
      {
        permission: {
          hook: async () => {
            throw new Error("nope");
          },
        },
      },
      async () => undefined,
    ),
    "skipped",
  );
});

test("the worktree's own plugin instance lets the child work and records where it ran", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"));
  const there = await h.boot(worktree);
  assert.deepEqual(Object.keys(there.tools), h.toolNames);
  assert.ok(there.tools.task_pr, "the worktree instance must expose task_pr");
  await h.use(there, child, "edit", { path: "src/invoice.ts" });
  await h.use(there, child, "subagent", {
    agent: "worker",
    description: "no label",
  });
  await h.idle(there, child);
  assert.match(await h.taskFile("T-1"), /status: running/);
  await h.submit(child, "T-1");
  await h.idle(there, child);
  assert.match(await h.taskFile("T-1"), /status: in-review/);
  // A session the plugin did not start is left alone.
  await h.use(there, "someone-else", "edit", {});
  await h.idle(there, "someone-else");
  assert.match(await h.taskFile("T-1"), new RegExp(`session: ${child}`));
  assert.equal(await exists(h.state("routing.jsonl")), false);
  assert.equal(await exists(h.state("context/T-1.md")), false);
});

test("a child that is not in its worktree can do nothing but move there", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  h.world.moveFails = true;
  const child = await h.start(await h.delegate("worker", "[impl/low] T-1 x"));
  for (const tool of ["edit", "shell", "skill", "read"])
    await assert.rejects(
      h.use(h.at, child, tool, {}),
      new RegExp(
        `This session must work in ${worktree}, not ${h.home}\\. Call opencode_session_move`,
      ),
    );
  await h.use(h.at, child, "opencode_session_move", { directory: worktree });
  await h.idle(h.at, child);
  const failed = { content: "stuck", metadata: {} };
  await h.at.hooks["execute.after"]({
    tool: "subagent",
    status: "completed",
    id: "c1",
    sessionID: "chief",
    agent: "chief",
    messageID: "m1",
    input: {},
    result: failed,
  });
  assert.match(failed.content, /Could not move T-1 into/);
  assert.match(
    failed.content,
    /ran in the home repo, not the worktree on its task \(worktrees\/app\/T-1\)/,
  );
  assert.equal(await exists(h.state("routing.jsonl")), false);
  // The same holds if it moves into some other worktree.
  await h.worktree({ task: "T-9", repo: "app" });
  const other = await h.boot(path.join(h.home, "worktrees/app/T-9"));
  await assert.rejects(
    h.use(other, child, "edit", {}),
    /This session must work in .*worktrees\/app\/T-1, not .*worktrees\/app\/T-9/,
  );
  await h.use(other, child, "opencode_session_move", {});
});

test("a review is a fresh session in the same worktree", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  await assert.rejects(
    h.delegate("reviewer", "[review/spec] T-1", { child: "child-1" }),
    /A review starts a fresh session\. Send \[review\/spec\] without a sessionID\./,
  );
  await assert.rejects(
    h.delegate("reviewer", "[review/spec]"),
    /Put the task id straight after the label/,
  );
  const sent = await h.delegate("reviewer", "[review/spec] T-1");
  assert.equal(sent.model, `${PROVIDER}/tier-strong#high`);
  assert.match(sent.prompt, /Session: .*\.chief\/sessions\/.*\/spec\.md/);
  assert.match(
    sent.prompt,
    new RegExp(`Worktree: ${worktree} on branch task/T-1`),
  );
  const child = await h.start(sent);
  assert.equal(h.world.sessions[child], worktree);
  assert.match(await h.taskFile("T-1"), /label: review\/spec/);
  assert.doesNotMatch(await h.taskFile("T-1"), /review: finished/);
});

test("a task stays open until its review has finished", async () => {
  const h = await fullHost();
  await h.doc("T-1");
  await h.worktree({ task: "T-1", repo: "app" });
  const worktree = path.join(h.home, "worktrees/app/T-1");
  const impl = await h.start(await h.delegate("worker", "[impl/high] T-1 x"));
  const there = await h.boot(worktree);
  await h.submit(impl, "T-1");
  await h.idle(there, impl);
  assert.match(await h.taskFile("T-1"), /status: in-review/);
  assert.doesNotMatch(await h.taskFile("T-1"), /review: finished/);
  assert.match(await h.status({ task: "T-1" }), /T-1\t-\tin-review\t/);
  await h.reviewBoth(there, "T-1");
  const after = await h.taskFile("T-1");
  assert.match(after, /review: finished/);
  assert.match(after, /findings: pending/);
  assert.match(after, /status: done/);
  assert.match(after, /base: origin\/main/);
  assert.match(await h.status({ task: "T-1" }), /T-1\t-\tdone\t/);
  assert.equal(await exists(h.state("routing.jsonl")), false);
  assert.equal(await exists(h.state("context")), false);
});

test("git push is refused for the chief, in the home repo and in a worktree", async () => {
  const h = await fullHost();
  const there = await h.boot(await ready(h));
  const shell = (instance, command) =>
    h.use(instance, "anyone", "shell", { command }, "chief");
  for (const command of [
    "git push",
    "git push origin HEAD",
    "git -C repos/app push",
    "cd repos/app && git push -u origin x",
    "git --no-pager push",
    "git -c a.b=c push",
  ]) {
    await assert.rejects(
      shell(h.at, command),
      /Pushing is left to the user/,
      command,
    );
    await assert.rejects(
      shell(there, command),
      /Pushing is left to the user/,
      command,
    );
  }
  for (const command of [
    "git stash push",
    "git log --grep push",
    "git status",
    "npm run push",
    "git commit -m push-fix",
  ])
    await shell(h.at, command);
  const off = await fullHost({ push: "allow" });
  await off.use(off.at, "anyone", "shell", { command: "git push" }, "chief");
  assert.equal(off.world.asks.length, 0);
  await off.use(off.at, "anyone", "shell", { command: "git push" }, "build");
  assert.equal(off.world.asks.length, 0);
  await h.use(h.at, "anyone", "shell", { command: "git push" }, "worker");
});

test("push: ask prompts the user and respects a denial", async () => {
  const h = await fullHost({ push: "ask" });
  await h.use(
    h.at,
    "anyone",
    "shell",
    { command: "git push origin HEAD" },
    "chief",
  );
  assert.equal(h.world.asks.length, 1);
  assert.equal(h.world.asks[0].action, "shell");
  assert.deepEqual(h.world.asks[0].resources, ["git push origin HEAD"]);
  assert.deepEqual(h.world.asks[0].save, ["git push *"]);
  h.world.askDenied = true;
  await assert.rejects(
    h.use(h.at, "anyone", "shell", { command: "git push" }, "chief"),
    /Permission denied by user/,
  );
});

test("task_worktree writes a task file, and idle updates its status", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  let file = await h.taskFile("T-1");
  assert.match(
    file,
    /^---\nstatus: queued\nrepo: app\nworktree: .*\nbranch: task\/T-1\n/,
  );
  assert.match(file, /^# T-1$/m);
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  const child = await h.start(sent);
  file = await h.taskFile("T-1");
  assert.match(file, /status: running/);
  assert.match(file, new RegExp(`session: ${child}`));
  await h.submit(child, "T-1");
  // The home instance is not the run after a successful move, so its idle leaves the task running.
  await h.idle(h.at, child);
  assert.match(await h.taskFile("T-1"), /status: running/);
  await h.idle(await h.boot(worktree), child);
  file = await h.taskFile("T-1");
  assert.match(file, /status: in-review/);
  assert.equal(h.world.sessions[child], worktree);
});

test("task_status refreshes from git and orders decisions first", async () => {
  const h = await fullHost();
  await ready(h, "T-1");
  await ready(h, "T-2");
  const two = path.join(h.home, "worktrees/app/T-2");
  await writeFile(path.join(two, "new.ts"), "x");
  git(two, "add", "-A");
  git(two, "commit", "-q", "-m", "work");
  await h.setTask("T-2", { status: "needs-decision" });
  await h.setTask("T-3", { status: "blocked", title: "Stuck" });
  const out = await h.status({});
  assert.match(out, /Updated \.chief\/sessions\//);
  assert.match(out, /^task\ttitle\tstatus\tagent\tmodel\tmatch\t/);
  const lines = out.trim().split("\n").slice(1).filter((line) => !line.startsWith("# "));
  // Areas are always on: the row with no repo sits in the "-" group, then decisions before queued within the area.
  assert.match(lines[0], /^T-3\tStuck\tblocked\t-\t-\t-\t-/);
  assert.match(
    lines[1],
    /^T-2\t-\tneeds-decision\t-\t-\t-\tapp\ttask\/T-2\tclean\tahead=1/,
  );
  assert.match(
    lines[2],
    /^T-1\t-\tqueued\t-\t-\t-\tapp\ttask\/T-1\tclean\tahead=0/,
  );
  assert.match(await h.taskFile("T-2"), /status: needs-decision/);
  assert.match(
    await h.status({ task: "T-1" }),
    /^task\ttitle[\s\S]*\nT-1\t-\tqueued\t-\t-\t-\t/,
  );
});

test("task_status prints session_key, doc path and pr_url", async () => {
  const h = await fullHost();
  await h.sessionStart({
    title: "Status sprint",
    slug: "status-sprint",
    session: "ses_status",
  });
  await h.open({
    title: "Print doc link",
    task: "print-doc",
    session: "ses_status",
    doneWhen: "`npm test`",
    ac: "WHEN status is read, the system SHALL name the doc.",
  });
  const unbound = await h.status({ task: "print-doc" });
  assert.match(unbound, /\tsession_key\tdoc_path\tpr_url/);
  assert.match(
    unbound,
    /print-doc\t[\s\S]*\tstatus-sprint\tsessions\/status-sprint\/spec\.md\t-/,
  );
  await upsertTask(openStore(h.home, h.stateDir), "print-doc", {
    prUrl: "https://github.com/org/app/pull/7",
  });
  const withPr = await h.status({ task: "print-doc" });
  assert.match(
    withPr,
    /\tstatus-sprint\tsessions\/status-sprint\/spec\.md\thttps:\/\/github.com\/org\/app\/pull\/7/,
  );
});

test("repo_index lists areas, lists an area, and resolves a repo", async () => {
  const h = await fullHost();
  await h.put(
    "AGENTS.md",
    `# Home\n\n## Areas\n\n- billing — see areas/billing.md\n`,
  );
  await h.put(
    "areas/billing.md",
    areaMarkdown([
      {
        name: "app",
        path: "repos/app",
        clone: "file:///tmp/unused.git",
        notes: "read its AGENTS.md first",
      },
      {
        name: "contract",
        path: "repos/contract",
        clone: "https://example.com/contract.git",
      },
    ]),
  );
  assert.match(
    await h.index({}),
    /Areas:[\s\S]*billing\tareas\/billing\.md\t2 repo/,
  );
  assert.match(await h.index({ area: "billing" }), /app\trepos\/app/);
  const one = await h.index({ repo: "app" });
  assert.match(one, /name: app/);
  assert.match(one, /clone: file:\/\/\/tmp\/unused\.git/);
  assert.match(one, /notes: read its AGENTS.md first/);
  await assert.rejects(
    h.index({ repo: "missing" }),
    /No pointer for "missing"/,
  );
});

test("area_find matches keywords, reverse deployedBy, and reports no match", async () => {
  const h = await fullHost();
  await h.put("AGENTS.md", `# Home\n\n## Areas\n\n- plat — see areas/plat.md\n`);
  await h.put(
    "areas/plat.md",
    [
      "---",
      "summary: Platform control plane",
      "keywords: crossplane, rollout",
      "repos:",
      "  - name: xr-rollout-controller",
      "    path: repos/xr-rollout-controller",
      "    clone: https://example.com/x.git",
      "    purpose: Rolls out compositions",
      "  - name: gitops",
      "    path: repos/gitops",
      "    clone: https://example.com/g.git",
      "    deployedBy: xr-rollout-controller pipeline",
      "---",
      "",
      "# Plat",
      "",
    ].join("\n"),
  );
  const kw = await h.find({ query: "Crossplane" });
  assert.match(kw, /plat/);
  assert.match(kw, /keywords/);
  assert.match(kw, /xr-rollout-controller/);
  const rev = await h.find({ query: "xr-rollout-controller" });
  assert.match(rev, /gitops[^\n]*deployedBy/);
  const none = await h.find({ query: "zzzunknown" });
  assert.match(none, /No match/);
  assert.match(none, /plat/);
});

test("old area pointer lines are flagged until rewritten, with schema and before/after", async () => {
  const h = await fullHost();
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`);
  await h.put(
    "areas/billing.md",
    `# Billing\n\n- app — Application — repos/app — file:///tmp/x.git — read AGENTS.md\n`,
  );
  const listed = await h.index({});
  assert.match(listed, /Areas:[\s\S]*billing\tareas\/billing\.md\t0 repo/);
  assert.match(listed, /not in the structured front-matter format/);
  assert.match(listed, /Target schema:/);
  assert.match(listed, /Before \(old loose pointer lines\):/);
  assert.match(listed, /After:/);
  assert.match(listed, /repos:\n {2}- name: payments-api/);
  await ready(h, "T-1");
  assert.match(await h.status({}), /not in the structured front-matter format/);

  await h.put(
    "areas/billing.md",
    areaMarkdown([
      {
        name: "app",
        path: "repos/app",
        clone: "file:///tmp/x.git",
        branch: "main",
      },
    ]),
  );
  assert.doesNotMatch(
    await h.index({}),
    /not in the structured front-matter format/,
  );
  assert.match(await h.index({ repo: "app" }), /branch: main/);
});

test("task_worktree clones a missing repo from its area pointer only", async () => {
  const h = await fullHost();
  const bare = path.join(h.home, "remotes/newsvc.git");
  await mkdir(path.dirname(bare), { recursive: true });
  git(h.home, "init", "--bare", "-q", bare);
  // Seed the bare remote from the existing app repo
  git(h.app, "remote", "add", "bare", bare);
  git(h.app, "push", "-q", "bare", "main:main");
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`);
  await h.put(
    "areas/billing.md",
    areaMarkdown([
      { name: "newsvc", path: "repos/newsvc", clone: bare, branch: "main" },
    ]),
  );
  assert.equal(await exists(path.join(h.home, "repos/newsvc")), false);
  assert.match(
    await h.worktree({ task: "T-9", repo: "newsvc" }),
    /Cloned newsvc from its area pointer/,
  );
  assert.equal(
    git(
      path.join(h.home, "repos/newsvc"),
      "rev-parse",
      "--is-inside-work-tree",
    ),
    "true",
  );
  assert.match(
    git(
      path.join(h.home, "worktrees/newsvc/T-9"),
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ),
    /task\/T-9/,
  );
  // No pointer: refuse rather than take an arbitrary URL
  await assert.rejects(
    h.worktree({ task: "T-10", repo: "ghost" }),
    /No area file lists "ghost"/,
  );
  // A leftover features.areas is ignored: areas are always on.
  const legacy = await fullHost({ features: { areas: false } });
  await assert.rejects(
    legacy.worktree({ task: "T-11", repo: "ghost" }),
    /No area file lists "ghost"/,
  );
  assert.ok(legacy.tools.repo_index);
  assert.ok(legacy.tools.repo_clone);
});

test("task_status groups by area when area files exist", async () => {
  const h = await fullHost();
  await ready(h, "T-1");
  await ready(h, "T-2");
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`);
  await h.put(
    "areas/billing.md",
    areaMarkdown([
      { name: "app", path: "repos/app", clone: "file:///tmp/x.git" },
    ]),
  );
  const out = await h.status({});
  assert.match(out, /# billing/);
  assert.match(out, /Grouped by area/);
  assert.match(out, /T-1\t/);
});

test("the built-in worktree tool is refused in the home repo", async () => {
  const h = await fullHost();
  await assert.rejects(
    h.use(h.at, "chief", "opencode_worktree_create", {}),
    /makes a worktree of the home repo itself\. For a sub-repo, call task_worktree/,
  );
  const there = await h.boot(await ready(h));
  await h.use(there, "anyone", "opencode_worktree_create", {});
  const off = await fullHost({ worktrees: false });
  await off.use(off.at, "chief", "opencode_worktree_create", {});
});

async function withOrigin(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "README.md"), "x\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
  const bare = `${dir}.git`;
  git(
    path.dirname(bare),
    "init",
    "--bare",
    "-q",
    "-b",
    "main",
    path.basename(bare),
  );
  git(dir, "remote", "add", "origin", bare);
  git(dir, "push", "-q", "-u", "origin", "HEAD:main");
  git(dir, "remote", "set-head", "origin", "main");
  return bare;
}

test("narration names the bound worktree and does not warn when the session directory stays the home repo", async () => {
  const h = await fullHost();
  await ready(h);
  h.world.stickToHome = true;
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  const child = await h.start(sent);
  await h.idle(h.at, child);
  const result = { content: "done", metadata: {} };
  await h.at.hooks["execute.after"]({
    tool: "subagent",
    status: "completed",
    id: "c1",
    sessionID: "chief",
    agent: "chief",
    messageID: "m1",
    input: sent,
    result,
  });
  assert.match(result.content, /Bound T-1 to worktrees\/app\/T-1/);
  assert.doesNotMatch(
    result.content,
    /Moved |mismatch|not the worktree on its task/,
  );
  assert.equal(await exists(h.state("routing.jsonl")), false);
  assert.equal(h.world.sessions[child], path.join(h.home, "worktrees/app/T-1"));
});

test("a failed fetch is reported and does not branch from the local checkout", async () => {
  const h = await fullHost();
  git(
    h.app,
    "remote",
    "set-url",
    "origin",
    path.join(h.home, "remotes", "missing.git"),
  );
  await assert.rejects(
    h.worktree({ task: "T-7", repo: "app" }),
    /Could not fetch origin[\s\S]*not taken from the local checkout/,
  );
  assert.equal(await exists(path.join(h.home, "worktrees/app/T-7")), false);
});

test("task_status uses the stored base, not a stale local main", async () => {
  const h = await fullHost();
  for (let i = 0; i < 4; i++) {
    await writeFile(path.join(h.app, `extra-${i}.txt`), "x\n");
    git(h.app, "add", "-A");
    git(h.app, "commit", "-q", "-m", `extra ${i}`);
  }
  git(h.app, "push", "-q", "origin", "main");
  git(h.app, "reset", "--hard", "HEAD~4");
  await h.worktree({ task: "T-1", repo: "app" });
  const worktree = path.join(h.home, "worktrees/app/T-1");
  assert.match(
    await h.status({ task: "T-1" }),
    /T-1\t-\tqueued\t-\t-\t-\tapp\ttask\/T-1\tclean\tahead=0\tbehind=0/,
  );
  assert.match(await h.status({ task: "T-1", base: "main" }), /ahead=4/);
  await writeFile(path.join(worktree, "mine.txt"), "x\n");
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "task");
  assert.match(await h.status({ task: "T-1" }), /ahead=1/);
  const row = (await taskRows(openStore(h.home, h.stateDir))).find(
    (item) => item.task === "T-1",
  );
  assert.equal(row?.ahead, "1");
  assert.equal(row?.base, "origin/main");
  const recorded = await h.taskFile("T-1");
  await taskRows(openStore(h.home, h.stateDir));
  assert.equal(await h.taskFile("T-1"), recorded);
});

test("worktrees go under paths.worktrees, resolved from the home repo, as <repo>/<task>", async () => {
  const h = await fullHost({ paths: { worktrees: "trees" } });
  const made = path.join(h.home, "trees/app/T-1");
  assert.match(await h.worktree({ task: "T-1", repo: "app" }), new RegExp(made.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(git(made, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1");
  const there = await h.boot(made);
  assert.deepEqual(Object.keys(there.tools), h.toolNames);
  assert.ok(there.tools.task_pr);
  const custom = await fullHost({ paths: { worktree: "{task}-{repo}" } });
  await custom.worktree({ task: "T-2", repo: "app" });
  assert.equal(git(path.join(custom.home, "worktrees/T-2-app"), "rev-parse", "--abbrev-ref", "HEAD"), "task/T-2");
});

test("a worktrees folder outside the home repo works", async () => {
  const stamp = `wt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const root = path.join(await realpath(tmpdir()), stamp);
  const h = await fullHost({ paths: { worktrees: root } });
  try {
    const made = path.join(root, "app/T-1");
    await h.worktree({ task: "T-1", repo: "app" });
    assert.equal(git(made, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an area pointer may name a clone outside the home repo", async () => {
  const h = await fullHost();
  const dir = path.join(path.dirname(h.home), `kanzi-${path.basename(h.home)}`);
  try {
    const bare = await withOrigin(dir);
    await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n");
    await h.put(
      "areas/billing.md",
      areaMarkdown([{ name: "kanzi", path: dir, clone: bare }]),
    );
    const made = path.join(h.home, "worktrees", path.basename(dir), "T-1");
    assert.match(
      await h.worktree({ task: "T-1", repo: "kanzi" }),
      /Started from origin\/main/,
    );
    assert.equal(git(made, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1");
    assert.equal(await exists(dir), true);
    assert.equal(path.dirname(dir), path.dirname(h.home));
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(`${dir}.git`, { recursive: true, force: true });
  }
});

test("branchTemplate sets the worktree branch", async () => {
  const h = await fullHost({ branchTemplate: "feat/{wi}-{task}" });
  await h.worktree({ task: "T-12", repo: "app" });
  assert.equal(
    git(
      path.join(h.home, "worktrees/app/T-12"),
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ),
    "feat/12-T-12",
  );
  await h.worktree({ task: "T-13", repo: "app", branch: "hotfix/by-hand" });
  assert.equal(
    git(
      path.join(h.home, "worktrees/app/T-13"),
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ),
    "hotfix/by-hand",
  );
});

test("per-repo settings.branchTemplate overrides the plugin option", async () => {
  const h = await fullHost({ branchTemplate: "feat/{wi}-{task}" });
  await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n");
  await h.put(
    "areas/billing.md",
    areaMarkdown([
      {
        name: "app",
        path: "repos/app",
        clone: "file:///tmp/app.git",
        branchTemplate: "topic/{task}",
      },
    ]),
  );
  await h.worktree({ task: "T-20", repo: "app" });
  assert.equal(
    git(
      path.join(h.home, "worktrees/app/T-20"),
      "rev-parse",
      "--abbrev-ref",
      "HEAD",
    ),
    "topic/T-20",
  );
});

test("with worktrees off nothing is moved, and docs still apply", async () => {
  const h = await fullHost({ worktrees: false });
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /incomplete \(Problem; Solution; Done when\)/,
  );
  await h.doc("T-1");
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  assert.doesNotMatch(sent.prompt, /Worktree:/);
  const child = await h.start(sent);
  assert.equal(h.world.sessions[child], undefined);
  await h.use(h.at, child, "edit", {});
  await h.idle(h.at, child);
  assert.match(await h.taskFile("T-1"), /status: running/);
  assert.doesNotMatch(await h.taskFile("T-1"), /^worktree:/m);
  assert.equal(await exists(h.state("routing.jsonl")), false);
});

async function markDone(h, task = "T-1") {
  await h.setTask(task, { status: "done" });
}

async function finishReady(h, task = "T-1") {
  await upsertTask(openStore(h.home, h.stateDir), task, {
    review: "finished",
    findings: "none",
    verify: "pass",
  });
}

test("task_close records history, deletes artefacts, and drops the task from status and the board", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  await h.putState(
    "reports/T-1.md",
    "status: done\nRounded the invoice total.\n",
  );
  await markDone(h);
  await finishReady(h);
  assert.match(await h.removeWorktree({ task: "T-1" }), /removed/);
  assert.equal(await exists(worktree), false);
  assert.match(
    await h.close({ task: "T-1", outcome: "Shipped the rounding fix" }),
    /Closed T-1[\s\S]*Deleted:.*reports\/T-1\.md/,
  );
  assert.equal(await exists(path.join(h.home, "wiki/closed-tasks.md")), false);
  const [record] = await listTaskHistory(openStore(h.home, h.stateDir), "T-1");
  assert.equal(record.outcome, "Shipped the rounding fix");
  assert.equal(record.doneWhen, "npm test");
  assert.equal(await exists(await h.located("reports/T-1.md")), false);
  assert.equal(await exists(await h.located("tasks/T-1.md")), false);
  assert.equal((await await h.getWorktree("T-1")) !== undefined, false);
  assert.match(await h.status({}), /No tasks recorded/);
  assert.deepEqual(await taskRows(openStore(h.home, h.stateDir)), []);
});

test("task_close refuses before gates pass and refuses a dirty or unmerged worktree", async () => {
  const h = await fullHost();
  await ready(h);
  await assert.rejects(h.close({ task: "T-1" }), /is queued, not done/);
  await markDone(h);
  await finishReady(h);
  await writeFile(path.join(h.home, "worktrees/app/T-1", "scratch.txt"), "x");
  await assert.rejects(
    h.close({ task: "T-1" }),
    /uncommitted changes[\s\S]*does not remove a dirty worktree/,
  );
  await rm(path.join(h.home, "worktrees/app/T-1", "scratch.txt"));
  await writeFile(path.join(h.home, "worktrees/app/T-1", "new.ts"), "x");
  git(path.join(h.home, "worktrees/app/T-1"), "add", "-A");
  git(path.join(h.home, "worktrees/app/T-1"), "commit", "-q", "-m", "work");
  await assert.rejects(
    h.close({ task: "T-1" }),
    /is not merged[\s\S]*stays open until the branch is merged[\s\S]*does not remove an unmerged worktree/,
  );
  assert.equal(await exists(await h.located("tasks/T-1.md")), true);

  const high = await fullHost();
  await high.doc("T-2");
  await high.worktree({ task: "T-2", repo: "app" });
  await high.putState("reports/T-2.md", "status: done\n");
  await markDone(high, "T-2");
  await assert.rejects(
    high.close({ task: "T-2" }),
    /profile routing requires a finished review/,
  );
  const reviewTree = path.join(high.home, "worktrees/app/T-2");
  await high.reviewBoth(await high.boot(reviewTree), "T-2");
  const afterReview = await high.taskFile("T-2");
  assert.match(afterReview, /review: finished/);
  assert.match(afterReview, /findings: pending/);
  assert.match(afterReview, /status: done/);
  await assert.rejects(
    high.close({ task: "T-2" }),
    /Findings for T-2 are still pending/,
  );
  await high.findings({ task: "T-2", findings: "none" });
  await assert.rejects(
    high.close({ task: "T-2" }),
    /needs a passing task_verify/,
  );
  await high.doc(
    "T-2",
    '# T-2\nProblem: x\nSolution: x\nDone when: `node -e "process.exit(0)"`\n',
  );
  assert.match(await high.verify({ task: "T-2" }), /^Verify: pass/);
  await high.removeWorktree({ task: "T-2" });
  assert.match(
    await high.close({ task: "T-2", outcome: "Approved" }),
    /Closed T-2/,
  );
});

test("task_close treats a squash-merged branch as merged when the clean worktree matches the base", async () => {
  const h = await fullHost();
  const worktree = await ready(h);
  await h.put("worktrees/app/T-1/new.ts", "export const n = 1\n");
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "work");
  git(h.app, "checkout", "-q", "main");
  git(h.app, "merge", "--squash", "task/T-1");
  git(h.app, "commit", "-q", "-m", "squash the task");
  git(h.app, "push", "-q", "origin", "main");
  const merged = git(h.app, "branch", "--merged")
    .split("\n")
    .map((line) => line.replace(/^[*+]?\s+/, "").trim());
  assert.equal(merged.includes("task/T-1"), false);
  assert.equal(
    git(worktree, "rev-parse", "HEAD^{tree}"),
    git(h.app, "rev-parse", "origin/main^{tree}"),
  );
  await h.putState("reports/T-1.md", "status: done\nSquash landed.\n");
  await markDone(h);
  await finishReady(h);
  assert.match(
    await h.close({ task: "T-1", outcome: "Squash landed" }),
    /Closed T-1[\s\S]*deleted the merged branch task\/T-1/,
  );
  assert.equal(await exists(worktree), false);
  assert.equal(git(h.app, "branch", "--list", "task/T-1"), "");

  const later = await fullHost();
  const laterTree = await ready(later);
  await later.put("worktrees/app/T-1/new.ts", "export const n = 1\n");
  git(laterTree, "add", "-A");
  git(laterTree, "commit", "-q", "-m", "work");
  git(later.app, "checkout", "-q", "main");
  git(later.app, "merge", "--squash", "task/T-1");
  git(later.app, "commit", "-q", "-m", "squash the task");
  await later.put("repos/app/later.ts", "export const later = true\n");
  git(later.app, "add", "-A");
  git(later.app, "commit", "-q", "-m", "main moved on");
  git(later.app, "push", "-q", "origin", "main");
  await later.putState(
    "reports/T-1.md",
    "status: done\nSquash landed earlier.\n",
  );
  await markDone(later);
  await finishReady(later);
  assert.match(
    await later.close({ task: "T-1", outcome: "Squash still on main" }),
    /Closed T-1/,
  );
  assert.equal(await exists(laterTree), false);

  const open = await fullHost();
  const openTree = await ready(open);
  await open.put("worktrees/app/T-1/new.ts", "export const n = 2\n");
  git(openTree, "add", "-A");
  git(openTree, "commit", "-q", "-m", "unmerged work");
  await open.putState("reports/T-1.md", "status: done\nNot merged.\n");
  await markDone(open);
  await finishReady(open);
  await assert.rejects(
    open.close({ task: "T-1" }),
    /is not merged[\s\S]*does not remove an unmerged worktree/,
  );
  assert.equal(await exists(openTree), true);
});

test("task_close force-abandons a non-done task for custom-agent work", async () => {
  const h = await fullHost({
    wikiPath: "docs/wiki",
    delegate: { "[pr]": { agent: "pr", work: true } },
  });
  await rm(path.join(h.home, "wiki"), { recursive: true, force: true });
  await h.put("docs/wiki/index.md", "# Wiki\n");
  await ready(h);
  await h.putState(
    "reports/T-1.md",
    "status: blocked\nWaiting on review of the PR agent change.\n",
  );
  await h.removeWorktree({ task: "T-1" });
  // task_worktree_remove marks the task done; put it back to blocked to exercise force-abandon.
  // Force still needs a finished review and settled findings under profile routing.
  await finishReady(h);
  await h.setTask("T-1", { status: "blocked" });
  await assert.rejects(h.close({ task: "T-1" }), /is blocked, not done/);
  assert.match(
    await h.close({
      task: "T-1",
      force: true,
      outcome: "Abandoned the PR agent attempt",
    }),
    /Closed T-1/,
  );
  const [record] = await listTaskHistory(openStore(h.home, h.stateDir), "T-1");
  assert.equal(record.outcome, "Abandoned the PR agent attempt");
  assert.equal(
    await exists(path.join(h.home, "docs/wiki/closed-tasks.md")),
    false,
  );
  assert.equal(await exists(await h.located("tasks/T-1.md")), false);
  assert.equal(await exists(await h.located("reports/T-1.md")), false);
});

test("/chief-close asks for the task and runs the same close", async () => {
  const h = await fullHost();
  await ready(h);
  await h.putState("reports/T-1.md", "status: done\nAll checks green.\n");
  await markDone(h);
  await finishReady(h);
  await h.removeWorktree({ task: "T-1" });
  h.world.formAnswer = { task: "T-1", outcome: "Merged", force: "no" };
  const msg = await h.runCommand("chief-close");
  // Immediate "Asking…" reply, then the close result (delivery forwarded on both).
  assert.match(msg.text, /Closed T-1/);
  assert.doesNotMatch(msg.text, /Wiki:/);
  assert.equal(await exists(await h.located("tasks/T-1.md")), false);
  assert.equal(h.world.lastForm.title, "Close a chief of staff task");
  const taskField = h.world.lastForm.fields.find(
    (field) => field.key === "task",
  );
  assert.ok(taskField.options?.some((option) => option.value === "T-1"));
  assert.ok(
    h.messages.some((entry) => /Asking which task to close/.test(entry.text)),
  );
});

test("/chief-close <task> closes without a form when the prompt carries the id", async () => {
  const h = await fullHost();
  await ready(h);
  await h.putState("reports/T-1.md", "status: done\nAll checks green.\n");
  await markDone(h);
  await finishReady(h);
  await h.removeWorktree({ task: "T-1" });
  const msg = await h.runCommand("chief-close", "chief", "T-1 Merged");
  assert.match(msg.text, /Closed T-1/);
  assert.equal(h.world.lastForm, undefined);
});

test("a clone outside home named by an area path still gets its worktree under the worktrees folder", async () => {
  const h = await fullHost();
  const dir = path.join(path.dirname(h.home), `side-${path.basename(h.home)}`);
  try {
    const bare = await withOrigin(dir);
    await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n");
    await h.put("areas/billing.md", areaMarkdown([{ name: "svc", path: dir, clone: bare }]));
    const made = path.join(h.home, "worktrees", path.basename(dir), "T-1");
    await h.worktree({ task: "T-1", repo: "svc" });
    assert.equal(git(made, "rev-parse", "--abbrev-ref", "HEAD"), "task/T-1");
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(`${dir}.git`, { recursive: true, force: true });
  }
});

test("adopting a worktree outside the worktrees folder is refused and names the folder", async () => {
  const h = await fullHost();
  const dir = path.join(path.dirname(h.home), `adopt-out-${path.basename(h.home)}`);
  try {
    const bare = await withOrigin(dir);
    await h.put("AGENTS.md", "# Home\n\n- billing — see areas/billing.md\n");
    await h.put("areas/billing.md", areaMarkdown([{ name: "kanzi", path: dir, clone: bare }]));
    const outside = `${dir}.wt/T-1`;
    git(dir, "worktree", "add", "-q", "-b", "task/T-1", outside);
    await assert.rejects(
      h.worktree({ task: "T-1", repo: "kanzi", path: outside }),
      (error) => /outside the worktrees folder/.test(error.message),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(`${dir}.wt`, { recursive: true, force: true });
    await rm(`${dir}.git`, { recursive: true, force: true });
  }
});

test("adopting a worktree records baseCommit, and re-adopting fills a missing one", async () => {
  const h = await fullHost();
  const adopted = path.join(h.home, "worktrees/app-adopted");
  git(h.app, "worktree", "add", "-q", "-b", "task/T-1", adopted);
  await h.worktree({ task: "T-1", repo: "app", path: adopted });
  const tip = git(h.app, "rev-parse", "origin/main");
  const store = openStore(h.home, h.stateDir);
  const { loadWorktrees } = await import("../src/store/worktrees.ts").then((m) => ({ loadWorktrees: m.listWorktrees }));
  const rec = (await loadWorktrees(store)).find((r) => r.task === "T-1");
  assert.equal(rec.baseCommit, tip);
  assert.equal((await h.taskFile("T-1")).includes(`base_commit: ${tip}`), true);
  // Drop the baseCommit from both records, then call again.
  await upsertTask(store, "T-1", { baseCommit: undefined });
  const { saveWorktree } = await import("../src/store/worktrees.ts");
  await saveWorktree(store, "T-1", { ...rec, baseCommit: undefined, base: undefined });
  const again = await h.worktree({ task: "T-1", repo: "app", path: adopted });
  assert.doesNotMatch(again, /Already recorded/);
  assert.equal((await loadWorktrees(store)).find((r) => r.task === "T-1").baseCommit, tip);
  assert.match(await h.taskFile("T-1"), new RegExp(`base_commit: ${tip}`));
});

test("area checks default doneWhen at task_open and task_worktree, never overriding an explicit one", async () => {
  const h = await fullHost();
  await h.put("AGENTS.md", `# Home\n\n- billing — see areas/billing.md\n`);
  await h.put("areas/billing.md", areaMarkdown([{ name: "app", path: "repos/app", checks: "npm test && npm run lint", setup: "npm ci", deployedBy: "gitops", release: "tag v*" }]));
  const ac = "WHEN done, the system SHALL pass.";
  await assert.rejects(() => h.open({ title: "No repo", ac }), /requires doneWhen/);
  await h.open({ title: "From checks", repo: "app", ac });
  assert.match(await h.taskFile("from-checks"), /npm test && npm run lint/);
  await h.open({ title: "Explicit", repo: "app", doneWhen: "`make check`", ac });
  const explicit = await h.taskFile("explicit");
  assert.match(explicit, /make check/);
  assert.doesNotMatch(explicit, /npm run lint/);
  await h.worktree({ task: "explicit", repo: "app" });
  assert.doesNotMatch(await h.taskFile("explicit"), /npm run lint/);
  await h.doc("T-1");
  await h.worktree({ task: "T-1", repo: "app" });
  const sent = await h.delegate("worker", "[impl/low] T-1 x");
  assert.match(sent.prompt, /- Checks: npm test && npm run lint\n- Setup: npm ci\n- Deployed by: gitops\n- Release: tag v\*/);
});
