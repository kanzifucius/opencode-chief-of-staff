import type { TaskFile } from "../store/tasks.ts"

// Review is required on every task before close or task_pr.
export function reviewRequired(_task?: Pick<TaskFile, "complexity">) {
  return true
}

// A passing verify is required on every task before close or task_pr.
export function finishVerifyRequired(_task?: TaskFile) {
  return true
}
