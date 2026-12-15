import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile, writeFile } from "node:fs/promises"
import { fullHost } from "./harness.mjs"
import { openStore } from "../src/store/paths.ts"
import { findSessionBrief, syncSessionChecklist } from "../src/store/sessions.ts"
import { closeTask } from "../src/tools/close.ts"
import { listTaskHistory } from "../src/store/history.ts"
import { upsertTask } from "../src/store/tasks.ts"
import { taskPath } from "../src/store/layout.ts"
import { saveWorktree } from "../src/store/worktrees.ts"

for (const stage of ["validated", "archive", "worktree", "wiki", "checklist", "cleanup"]) {
  test(`retry interrupted ${stage} checkpoint across stores`, async () => {
    const h = await fullHost()
    const briefSession = "ses_retry"
    await h.briefEnsure({ title: "Retry", session: briefSession })
    const [left, right] = [0, 1].map(() => openStore(h.home, h.stateDir))
    const task = "retry"
    await upsertTask(left, task, { briefSession, status: "queued", review: "finished", title: "Same" })
    await syncSessionChecklist(left, briefSession)
    const file = await taskPath(left, task)
    const original = await readFile(file)
    await saveWorktree(left, task, { created: false, path: left.home })
    const failing = { ...left, async save(kind, id, value) {
      if (kind === "closures" && value.stage === stage) {
        if (stage === "validated") await left.save(kind, id, value)
        throw Error("interrupted")
      }
      await left.save(kind, id, value)
    } }
    const input = { task, force: true, terminal: "cancelled", outcome: "Stopped" }
    await assert.rejects(closeTask({}, failing, input), /interrupted/)
    await Promise.all([left, right].map(store => closeTask({}, store, { task })))
    const history = await listTaskHistory(right)
    assert.deepEqual((await findSessionBrief(right, briefSession)).tasks.map(t => t.open), [false])
    assert.deepEqual(history.map(r => [r.terminal, r.outcome]), [["cancelled", "Stopped"]])
    await assert.rejects(readFile(file), { code: "ENOENT" })
    await writeFile(file, original)
    const result = await closeTask({}, right, input)
    assert.equal((await listTaskHistory(left)).length, 2)
    assert.equal((await readFile(result.wikiFile, "utf8")).split("Stopped").length, 3)
  })
}
