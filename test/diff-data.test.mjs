import test from "node:test"
import assert from "node:assert/strict"
import {
  FALLBACK_BASE,
  changeLines,
  countsByTask,
  fileMark,
  filetypeFor,
  lineLabel,
  loadSessionChanges,
  moveFile,
  nextScope,
} from "../src/tui/diff-data.ts"
import { diffHintParts, diffHints } from "../src/config/keys.ts"

const row = (task, extra = {}) => ({
  task,
  title: task,
  status: "running",
  worktree: "-",
  branch: "-",
  ahead: "0",
  base: "main",
  worktreePath: `/wt/${task}`,
  repo: "api",
  baseCommit: `base-${task}`,
  ...extra,
})

const file = (name, additions, deletions, status = "modified") => ({ file: name, patch: "@@\n+x", additions, deletions, status })

function stub(map) {
  const calls = []
  return {
    calls,
    vcs: {
      diff: async (input) => {
        calls.push(input)
        const out = map[input.location.directory]
        if (out instanceof Error) throw out
        return { location: {}, data: out ?? [] }
      },
    },
  }
}

test("groups changes by repo, then task, then file, with totals", async () => {
  const client = stub({
    "/wt/a": [file("z.ts", 3, 1), file("b.ts", 2, 0, "added")],
    "/wt/b": [file("c.ts", 1, 1)],
    "/wt/c": [file("d.ts", 5, 5)],
  })
  const changes = await loadSessionChanges(
    client,
    [row("a"), row("b"), row("c", { repo: "web" })],
    "branch",
  )
  assert.deepEqual(changes.repos.map((repo) => repo.repo), ["api", "web"])
  assert.equal(changes.repos[0].additions, 6)
  assert.equal(changes.additions, 11)
  assert.equal(changes.files, 4)
  const lines = changeLines(changes)
  assert.deepEqual(lines.map((line) => line.kind), ["repo", "task", "file", "file", "task", "file", "repo", "task", "file"])
  assert.equal(lines[2].file.file, "b.ts")
  assert.deepEqual(countsByTask(changes).a, { additions: 5, deletions: 1, files: 2 })
})

test("branch scope uses the stored start commit, falls back to origin/main, working sends no base", async () => {
  const client = stub({})
  await loadSessionChanges(client, [row("a"), row("b", { baseCommit: undefined })], "branch")
  assert.equal(client.calls.find((call) => call.location.directory === "/wt/a").base, "base-a")
  assert.equal(client.calls.find((call) => call.location.directory === "/wt/b").base, FALLBACK_BASE)
  assert.ok(client.calls.every((call) => call.untracked === "files" && call.mode === "branch"))
  const working = stub({})
  await loadSessionChanges(working, [row("a")], "working")
  assert.equal(working.calls[0].base, undefined)
  assert.equal(working.calls[0].mode, "working")
})

test("a failing or missing worktree becomes a note; done and worktree-less tasks are skipped", async () => {
  const client = stub({ "/wt/a": new Error("not a git repository") })
  const changes = await loadSessionChanges(
    client,
    [row("a"), row("done", { status: "done" }), row("none", { worktreePath: undefined })],
    "branch",
  )
  assert.equal(client.calls.length, 1)
  const task = changes.repos[0].tasks[0]
  assert.equal(task.error, "not a git repository")
  assert.match(lineLabel({ kind: "task", task }), /! not a git repository/)
})

test("done tasks load only when asked, with a gone note; own directory shows only when it has changes", async () => {
  const client = stub({ "/wt/d": new Error("x"), "/home": [file("h.ts", 1, 0)] })
  const rows = [row("d", { status: "done" })]
  const hidden = await loadSessionChanges(client, rows, "branch")
  assert.equal(hidden.repos.length, 0)
  const shown = await loadSessionChanges(client, rows, "branch", { includeDone: true, own: "/home" })
  const done = shown.repos.find((repo) => repo.repo === "api").tasks[0]
  assert.match(done.error, /gone/)
  const own = shown.repos.find((repo) => repo.repo === "session directory")
  assert.equal(own.tasks[0].files[0].file, "h.ts")
  const empty = await loadSessionChanges(stub({}), [], "branch", { own: "/home" })
  assert.equal(empty.repos.length, 0)
})

test("cursor skips headings and clamps at the ends", async () => {
  const client = stub({ "/wt/a": [file("a.ts", 1, 0), file("b.ts", 1, 0)] })
  const lines = changeLines(await loadSessionChanges(client, [row("a")], "branch"))
  const first = moveFile(lines, -1, 1)
  assert.equal(lines[first].kind, "file")
  const second = moveFile(lines, first, 1)
  assert.notEqual(second, first)
  assert.equal(moveFile(lines, second, 1), second)
  assert.equal(moveFile(lines, first, -1), first)
  assert.equal(moveFile([], -1, 1), -1)
})

test("scope toggles between branch and working", () => {
  assert.equal(nextScope("branch"), "working")
  assert.equal(nextScope("working"), "branch")
})

test("filetypeFor picks a highlight language from the extension, fileMark the status letter", () => {
  assert.equal(filetypeFor("src/tui/diff-view.tsx"), "tsx")
  assert.equal(filetypeFor("deploy/values.YAML"), "yaml")
  assert.equal(filetypeFor("infra/Dockerfile"), "dockerfile")
  assert.equal(filetypeFor("LICENSE"), undefined)
  assert.equal(filetypeFor(".gitignore"), undefined)
  assert.deepEqual(["added", "deleted", "modified"].map(fileMark), ["A", "D", "M"])
})

test("diffHintParts pairs each key with its label, and diffHints joins them", () => {
  const keys = { keyDiffUp: "up", keyDiffDown: "down", keyDiffScope: "d", keyDiffRefresh: "r", keyDiffDone: "t", keyDiffClose: "q" }
  const parts = diffHintParts(keys)
  assert.deepEqual(parts.map(([, label]) => label), ["files", "branch/working", "refresh", "done tasks", "close"])
  assert.equal(diffHints(keys), parts.map(([key, label]) => `${key} ${label}`).join("  "))
})
