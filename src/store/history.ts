import { appendEvent } from "./events.ts"
import { createHash } from "node:crypto"
import { mkdir, open } from "node:fs/promises"
import { withFileLock } from "./atomic.ts"
import type { Store } from "./paths.ts"
import { taskPath } from "./layout.ts"
import { terminalStates, type TerminalState, type TaskFile } from "./task-domain.ts"

export { terminalStates, type TerminalState } from "./task-domain.ts"

export type TerminalTask = Pick<TaskFile, "ac" | "completionRuns" | "reviewStale" | "task" | "session" | "briefSession" | "updated" | "review" |
  "reviewStandards" | "reviewSpec" | "reviewStandardsSession" | "reviewSpecSession" | "findings" | "reviewFindings" | "verify" | "spend"> & {
  title: string
  terminal: TerminalState
  closedAt: string
  revision: string
  commit?: string
  outcome?: string
}

export async function listTaskHistory(store: Store, id?: string) {
  const records = await store.all<TerminalTask>("history")
  return records.filter(record => id === undefined || record.task === id)
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt))
}

export async function taskGeneration(store: Store, task: string) {
  // A retry sees the same active file. A recreated ID can have byte-identical legacy data.
  const handle = await open(await taskPath(store, task), "r")
  let key: string
  let revision: string
  try {
    const info = await handle.stat({ bigint: true })
    revision = createHash("sha256").update(await handle.readFile()).digest("hex")
    key = createHash("sha256").update(`${task}:${info.ino}:${info.birthtimeNs}:${revision}`).digest("hex")
  } finally {
    await handle.close()
  }
  return { key, revision }
}

export function terminalRecord(file: TaskFile, revision: string, terminal: TerminalState, outcome?: string, commit?: string): TerminalTask {
  const { task, title, session, briefSession, updated, review, reviewStandards, reviewSpec,
    reviewStandardsSession, reviewSpecSession, findings, reviewFindings, verify, spend } = file
  return { task, title: title || task, session, briefSession, updated, review,
    ac: file.ac, completionRuns: file.completionRuns, reviewStale: file.reviewStale,
    reviewStandards, reviewSpec, reviewStandardsSession, reviewSpecSession, findings, reviewFindings, verify, spend,
    terminal, outcome, commit, revision, closedAt: new Date().toISOString() }
}

export async function archiveTask(store: Store, file: TaskFile, terminal: TerminalState, outcome?: string, commit?: string) {
  const { task } = file
  const { key, revision } = await taskGeneration(store, task)
  await mkdir(store.file("history"), { recursive: true })
  return withFileLock(store.file("history", `${key}.lock`), "history", async () => {
    const previous = await store.load<TerminalTask>("history", key)
    if (previous) {
      if (previous.terminal !== terminal) throw new Error(`${task} already archived as ${previous.terminal}.`)
    }
    const record = previous ?? terminalRecord(file, revision, terminal, outcome, commit)
    if (!previous) await store.save("history", key, record)
    await appendEvent(store, { kind: "lifecycle", action: terminal, task, actor: "chief",
      reasons: [record.outcome || `Archived as ${terminal}`] }, `archive:${key}`)
    return record
  })
}
