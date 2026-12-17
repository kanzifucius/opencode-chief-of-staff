import { createHash } from "node:crypto"
import type { Store } from "./paths.ts"
import { findSessionDoc } from "./sessions.ts"
import { loadTask } from "./tasks.ts"

/**
 * Friction is a gate refusal or a tool failure, recorded against the session it happened in.
 * session_close lists each distinct one as a retro candidate. Recording never throws: it must not mask the
 * error it describes.
 */
export type Friction = {
  session: string
  kind: "refusal" | "failure"
  tool: string
  task?: string
  message: string
  count: number
  first: string
  last: string
}

const MAX_MESSAGE = 400

export async function recordFriction(
  store: Store,
  input: { session: string; tool: string; task?: string; message: string; kind?: Friction["kind"] },
) {
  try {
    const message = input.message.replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE)
    if (!message || !input.session) return
    const hash = createHash("sha256").update(`${input.tool}\0${input.task ?? ""}\0${message}`).digest("hex").slice(0, 16)
    const id = `${input.session}~${hash}`
    const now = new Date().toISOString()
    const kind = input.kind ?? (/could not remove|permission denied|failed in |EACCES|git .* failed/i.test(message) ? "failure" : "refusal")
    await store.withLock(`friction:${id}`, "friction", async () => {
      const before = await store.load<Friction>("friction", id)
      await store.save("friction", id, before
        ? { ...before, count: before.count + 1, last: now }
        : { session: input.session, kind, tool: input.tool, task: input.task, message, count: 1, first: now, last: now })
    })
  } catch {
    // Best effort only.
  }
}

export async function listFriction(store: Store, sessions: readonly string[]) {
  const wanted = new Set(sessions)
  const rows = await store.all<Friction>("friction")
  return rows.filter(row => wanted.has(row.session)).sort((a, b) => a.first.localeCompare(b.first))
}

export function retroCandidates(rows: readonly Friction[]) {
  return rows.map(row =>
    `${row.tool}${row.task ? ` ${row.task}` : ""} (${row.kind}${row.count > 1 ? `, x${row.count}` : ""}): ${row.message}`)
}

// Which session a failure belongs to: the task's session when the call names a task, else the chat's session.
export async function frictionSession(store: Store, sessionID: string | undefined, task?: unknown) {
  try {
    if (typeof task === "string" && task) {
      const key = (await loadTask(store, task))?.sessionKey
      if (key) return key
    }
    if (sessionID) return (await findSessionDoc(store, sessionID))?.session ?? sessionID
  } catch {
    // fall through
  }
  return sessionID
}
