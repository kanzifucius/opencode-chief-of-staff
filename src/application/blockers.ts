import { isTaskId, type Store } from "../store/paths.ts"
import { blockedByCycle, dependencyIndex, listTasks, missingAdvice, upsertTask } from "../store/tasks.ts"

// Replaces the blockedBy edges of an open task. An empty list clears them.
// Same rules as task_open: blockers must be task ids on the same session, pending or completed, with no cycle.
export async function setBlockedBy(store: Store, task: string, raw: unknown) {
  if (!Array.isArray(raw)) throw new Error("blockedBy must be a list of task ids (an empty list clears the edges).")
  const ids: string[] = []
  for (const item of raw) {
    const id = String(item).trim()
    if (id && !ids.includes(id)) ids.push(id)
  }
  const files = await listTasks(store)
  const file = files.find(item => item.task === task)
  if (!file) throw new Error(`${task} is not an open task, so its blockedBy cannot be edited.`)
  if (file.status === "done") throw new Error(`${task} is done, so its blockedBy cannot be edited.`)
  const deps = await dependencyIndex(store, files)
  for (const id of ids) {
    if (!isTaskId(id)) throw new Error(`blockedBy names "${id}", which is not a task id.`)
    if (id === task) throw new Error(`${task} cannot block itself.`)
    const blocker = deps.get(id, file.sessionKey) ?? files.find(item => item.task === id)
    if (!blocker) throw new Error(`blockedBy names ${id}, which has no task record (missing). ${missingAdvice}`)
    if ("state" in blocker && blocker.state !== "pending" && blocker.state !== "completed")
      throw new Error(`blockedBy names ${id}, which was ${blocker.state}. Choose a replacement or drop the edge.`)
    if ((blocker.sessionKey ?? "") !== (file.sessionKey ?? ""))
      throw new Error(`blockedBy names ${id}, which is not on session ${file.sessionKey}. A blocker must sit on the same session.`)
  }
  if (blockedByCycle(task, ids, files)) throw new Error(`blockedBy would cycle: ${task} depends on ${ids.join(", ")}.`)
  const before = file.blockedBy ?? []
  await upsertTask(store, task, { blockedBy: ids.length ? ids : undefined })
  return `${task}: blockedBy ${before.length ? before.join(", ") : "(none)"} -> ${ids.length ? ids.join(", ") : "(none)"}.`
}
