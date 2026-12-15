import { createHash, randomUUID } from "node:crypto"
import type { Store } from "./paths.ts"
import type { TaskFile } from "./task-types.ts"

type Entry = {
  kind: "lifecycle" | "routing" | "review"
  action: string
  actor: string
  task: string
  runId?: string
  reasons: string[]
}
export type WorkflowEvent = Entry & { eventId: string; timestamp: string }

export async function workflowEvents(store: Store, task?: string) {
  const events = (await store.all<WorkflowEvent>("events")).filter(
    (event) => /^[a-f0-9]{64}$/.test(event.eventId) && (!task || task === event.task),
  )
  return events.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.eventId.localeCompare(b.eventId))
}

async function expireEvents(store: Store) {
  if (!(store.historyDays > 0)) return
  const cutoff = Date.now() - store.historyDays * 86_400_000
  for (const old of await workflowEvents(store)) {
    if (/^[a-f0-9]{64}$/.test(old.eventId) && Date.parse(old.timestamp) < cutoff)
      await store.remove("events", old.eventId)
  }
}

export async function appendEvent(store: Store, entry: Entry, identity: string = randomUUID()) {
  const eventId = createHash("sha256").update(identity).digest("hex")
  const event: WorkflowEvent = { ...entry, eventId, timestamp: new Date().toISOString() }
  // Immutable: a second writer with the same identity is a duplicate, not an overwrite.
  const duplicate = await store.saveUnlessExists("events", eventId, event)
  await expireEvents(store)
  return { eventId, duplicate }
}

export type EventContext = { actor?: string; runId?: string; reasons?: string[] }

export async function recordChanges(store: Store, before: TaskFile | undefined, next: TaskFile, context: EventContext = {}) {
  const record = async (kind: Entry["kind"], fields: (keyof TaskFile)[]) => {
    const reasons: string[] = []
    for (const field of fields) {
      const from = JSON.stringify(before?.[field])
      const to = JSON.stringify(next[field])
      if (from !== to) reasons.push(`${field}: ${from ?? "unset"} → ${to ?? "unset"}`)
    }
    if (reasons.length) await appendEvent(store, {
      task: next.task, kind, action: before ? "updated" : "created", actor: context.actor ?? "chief",
      runId: context.runId, reasons: [...context.reasons ?? [], ...reasons],
    })
  }
  await record("lifecycle", ["status", "execution", "assurance", "intervention", "verify", "prStatus", "blockedBy"])
  await record("review", ["review", "reviewStandards", "reviewSpec", "reviewStale", "findings", "reviewFindings"])
}
