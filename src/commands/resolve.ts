import { listTaskHistory } from "../store/history.ts"
import type { Store } from "../store/paths.ts"
import { listSessionDocs } from "../store/session-codec.ts"
import { listTasks } from "../store/tasks.ts"
import { resolveRef, type Resolved } from "./args.ts"

/** Resolve a task id against live tasks, and archived ones too unless `source` is `live`. */
export async function resolveTask(store: Store, input: string, source: "live" | "any" = "any"): Promise<Resolved> {
  const ids = new Set((await listTasks(store)).map((task) => task.task as string))
  if (source === "any") for (const record of await listTaskHistory(store)) ids.add(record.task as string)
  return resolveRef("task", input, [...ids].sort().map((id) => ({ id })))
}

/** Resolve a session key or slug to its file key. */
export async function resolveSession(store: Store, input: string): Promise<Resolved> {
  const docs = await listSessionDocs(store)
  return resolveRef("session", input, docs.map((doc) => ({ id: doc.session as string, aliases: doc.slug ? [doc.slug, doc.session as string] : [doc.session as string] })))
}
