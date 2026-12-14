declare const kind: unique symbol
type Id<K extends string> = string & { readonly [kind]: K }
export type TaskId = Id<"task">
export type SessionId = Id<"session">
export type BriefId = Id<"brief">
export type RunId = Id<"run">
export type WorktreeId = Id<"worktree">
export type DelegationId = Id<"delegation">

function parser<T extends string>(valid: (value: string) => boolean) {
  return (value: unknown): T | undefined =>
    typeof value === "string" && valid(value) ? value as T : undefined
}

const taskKey = (value: string) => /^[A-Za-z0-9][\w.-]*$/.test(value)
const opaque = (value: string) => value.trim().length > 0 && !/[\x00-\x1f]/.test(value)
export const parseTaskId = parser<TaskId>(taskKey)
export const parseWorktreeId = parser<WorktreeId>(taskKey)
export const parseRunId = parser<RunId>(opaque)
export const parseDelegationId = parser<DelegationId>(opaque)
export const parseBriefId = parser<BriefId>((value) => /^[a-z][a-z0-9-]{0,80}$/.test(value.trim()))
export const parseSessionId = parser<SessionId>((value) => {
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length < 200 && !trimmed.startsWith("_") &&
    !/[\/\\\0]/.test(trimmed) && !trimmed.includes("..")
})
