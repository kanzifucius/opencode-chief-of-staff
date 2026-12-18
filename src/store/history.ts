import { appendEvent } from "./events.ts"
import type { Store } from "./paths.ts"
import { dbTaskGeneration } from "./task-db.ts"
import { terminalStates, type TerminalState, type TaskFile } from "./task-domain.ts"

export { terminalStates, type TerminalState } from "./task-domain.ts"

export type TerminalTask = Pick<TaskFile, "ac" | "completionRuns" | "reviewStale" | "reviewSkipped" | "task" | "session" | "sessionKey" | "updated" | "review" |
  "reviewStandards" | "reviewSpec" | "reviewStandardsSession" | "reviewSpecSession" | "findings" | "reviewFindings" | "verify" | "spend"> & {
  title: string
  terminal: TerminalState
  closedAt: string
  revision: string
  commit?: string
  outcome?: string
  doneWhen?: string
  prUrl?: string
  // The recorded pull request was confirmed merged when the task closed.
  prMerged?: boolean
}

export async function listTaskHistory(store: Store, id?: string) {
  const records = await store.all<TerminalTask>("history")
  return records.filter(record => id === undefined || record.task === id)
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt))
}

export async function taskGeneration(store: Store, task: string) {
  // The key names one life of the row: a recreated id gets a new one even when its fields are identical.
  const db = store.peekDb()
  if (!db) throw new Error(`${task} does not exist.`)
  return dbTaskGeneration(db, task)
}

export function terminalRecord(file: TaskFile, revision: string, terminal: TerminalState, outcome?: string, commit?: string, extra: { title?: string; doneWhen?: string; prMerged?: boolean } = {}): TerminalTask {
  const { task, title, session, sessionKey, updated, review, reviewStandards, reviewSpec,
    reviewStandardsSession, reviewSpecSession, findings, reviewFindings, verify, spend } = file
  return { task, title: extra.title || title || task, doneWhen: extra.doneWhen || file.doneWhen, prUrl: file.prUrl, ...(extra.prMerged ? { prMerged: true } : {}), session, sessionKey, updated, review,
    ac: file.ac, completionRuns: file.completionRuns, reviewStale: file.reviewStale, reviewSkipped: file.reviewSkipped,
    reviewStandards, reviewSpec, reviewStandardsSession, reviewSpecSession, findings, reviewFindings, verify, spend,
    terminal, outcome, commit, revision, closedAt: new Date().toISOString() }
}

export async function archiveTask(store: Store, file: TaskFile, terminal: TerminalState, outcome?: string, commit?: string, extra: { title?: string; doneWhen?: string; prMerged?: boolean } = {}) {
  const { task } = file
  const { key, revision } = await taskGeneration(store, task)
  return store.withLock(`history:${key}`, "history", async () => {
    const previous = await store.load<TerminalTask>("history", key)
    if (previous) {
      if (previous.terminal !== terminal) throw new Error(`${task} already archived as ${previous.terminal}.`)
    }
    const record = previous ?? terminalRecord(file, revision, terminal, outcome, commit, extra)
    if (!previous) await store.save("history", key, record)
    await appendEvent(store, { kind: "lifecycle", action: terminal, task, actor: "chief",
      reasons: [record.outcome || `Archived as ${terminal}`] }, `archive:${key}`)
    return record
  })
}
