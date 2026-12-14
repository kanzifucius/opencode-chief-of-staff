import { createHash } from "node:crypto"
import { mkdir, open } from "node:fs/promises"
import { withFileLock } from "./atomic.ts"
import type { Store } from "./paths.ts"
import type { TaskFile } from "./tasks.ts"

export const terminalStates = ["completed", "cancelled", "abandoned", "superseded"] as const
export type TerminalState = typeof terminalStates[number]

export type TerminalTask = Pick<TaskFile, "task" | "session" | "briefSession" | "updated" | "review" |
  "reviewStandards" | "reviewSpec" | "reviewStandardsSession" | "reviewSpecSession" | "findings" | "verify" | "spend"> & {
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
  const handle = await open(store.file("tasks", `${task}.md`), "r")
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

export async function archiveTask(store: Store, file: TaskFile, terminal: TerminalState, outcome?: string, commit?: string) {
  const { task, title, session, briefSession, updated, review, reviewStandards, reviewSpec,
    reviewStandardsSession, reviewSpecSession, findings, verify, spend } = file
  const { key, revision } = await taskGeneration(store, task)
  await mkdir(store.file("history"), { recursive: true })
  await withFileLock(store.file("history", `${key}.lock`), "history", async () => {
    const previous = await store.load<TerminalTask>("history", key)
    if (previous) {
      if (previous.terminal !== terminal) throw new Error(`${task} already archived as ${previous.terminal}.`)
      return
    }
    const record: TerminalTask = { task, title: title || task, session, briefSession, updated, review,
      reviewStandards, reviewSpec, reviewStandardsSession, reviewSpecSession, findings, verify, spend,
      terminal, outcome, commit, revision, closedAt: new Date().toISOString() }
    await store.save("history", key, record)
  })
}
