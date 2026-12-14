import type { TaskFile } from "../store/tasks.ts"

// Profile routing requires a finished review on every task. Tier routing requires it only for high complexity.
export function reviewRequired(task: Pick<TaskFile, "complexity"> | undefined, profileRouting: boolean) {
  return profileRouting || task?.complexity?.level === "high"
}

// Profile routing requires a passing verify on every task. Tier routing requires it for high complexity or high stakes.
export function tierVerifyRequired(task: Pick<TaskFile, "stakes" | "complexity"> | undefined) {
  if (!task) return false
  return task.stakes === "high" || task.complexity?.level === "high"
}

export function finishVerifyRequired(task: TaskFile | undefined, profileRouting: boolean) {
  return profileRouting || tierVerifyRequired(task)
}
