import type { Findings, ReviewFinding, ReviewVerdict, TaskStatus } from "../store/task-types.ts"
import {
  approved,
  finishVerifyRequired,
  mandatoryBlock,
  pendingAxes,
  REVIEW_AXES,
  reviewComplete,
  reviewRequired,
  reviewSettled,
  type ReviewAxis,
} from "./finish.ts"

export type ExplainReview = {
  review?: "finished"
  reviewStandards?: ReviewVerdict
  reviewSpec?: ReviewVerdict
  reviewStale?: boolean
  findings?: Findings
  reviewFindings?: ReviewFinding[]
  verify?: "pass" | "fail"
}

export type BlockerEdge = { id: string; state: string }

export type BlockerInput = {
  archived: boolean
  waiting?: string
  edges: readonly BlockerEdge[]
  status?: TaskStatus
  reviewStale?: boolean
  reviewOpen?: boolean
  findings?: Findings
  mandatory?: string
  installFail?: boolean
  modelRefusal?: string
  budget?: string
  completion?: string
  verifyRequired?: boolean
  verify?: "pass" | "fail"
}

export type NextInput = {
  id: string
  archived: boolean
  status?: TaskStatus
  frontierWaiting?: string
  installFail?: boolean
  modelRefusal?: string
  reviewStale?: boolean
  reviewOpen?: boolean
  reviewAxes?: boolean
  pendingAxes?: readonly ReviewAxis[]
  reviewStarted?: boolean
  findings?: Findings
  reviewSettled?: boolean
  mandatory?: string
  profileRefusal?: string
  prep?: string
  budget?: string
  verify?: "pass" | "fail"
  verifyRequired?: boolean
  completion?: string
  implement: string
}

// Standing review and verify rules, plus the verdicts already stored on the task.
export function reviewRuleLines(task: ExplainReview, reviewAxes: boolean) {
  const lines = [
    reviewRequired()
      ? "Review is required before close or task_pr."
      : "Review is not required before close or task_pr.",
    finishVerifyRequired()
      ? "A passing task_verify is required before close or task_pr."
      : "A passing task_verify is not required before close or task_pr.",
  ]
  if (reviewAxes) {
    lines.push("features.reviewAxes is on. Send [review/standards] and [review/spec]. [review] is refused.")
    lines.push(`standards: ${task.reviewStandards ?? "not recorded"}; spec: ${task.reviewSpec ?? "not recorded"}`)
    const pending = pendingAxes(task)
    if (pending.length) lines.push(`Pending axes: ${pending.join(", ")}`)
    if (reviewComplete(task)) lines.push("Review is finished.")
    else if (reviewSettled(task))
      lines.push("Review axes have settled. Requested changes are ready for investigation. Close and task_pr need both axes to pass.")
    else lines.push("Review is not finished.")
  } else {
    lines.push("features.reviewAxes is off. Send [review].")
    lines.push(`Review: ${task.review ?? "not recorded"}`)
    lines.push(reviewComplete(task) ? "Review is finished." : "Review is not finished.")
  }
  if (task.reviewStale) lines.push("Review is stale. Implementation changed or cannot be checked.")
  lines.push(`Findings: ${task.findings ?? "not recorded"}`)
  const mandatory = mandatoryBlock(task)
  if (mandatory) lines.push(mandatory)
  lines.push("Mandatory findings block completion until they are fixed or excepted with a reason.")
  if (task.findings === "pending")
    lines.push("Findings stay pending until task_findings records confirmed, not-reproduced, or none.")
  lines.push(`verify: ${task.verify ?? "not recorded"}`)
  return lines
}

// Axes that have not passed and have not requested changes. A requested change is ready for task_findings.
export function axesToSend(task: ExplainReview) {
  return REVIEW_AXES.filter((axis) => {
    const value = axis === "standards" ? task.reviewStandards : task.reviewSpec
    return !approved(value) && value !== "changes-requested"
  })
}

// Current stops. Dependency text comes from refusalFor when the frontier gate is on.
export function blockerLines(input: BlockerInput) {
  const lines = [edgeLine(input)]
  if (input.status === "blocked") lines.push("Status is blocked.")
  if (input.status === "needs-decision") lines.push("Status is needs-decision.")
  if (input.reviewStale) lines.push("Review is stale.")
  if (input.reviewOpen && (input.status === "done" || input.status === "in-review"))
    lines.push("Required review is unfinished.")
  if (input.findings === "pending") lines.push("Findings are pending.")
  if (input.findings === "not-reproduced") lines.push("Findings were not reproduced.")
  if (input.mandatory) lines.push(input.mandatory)
  if (input.installFail) lines.push("Dependency install failed.")
  if (input.modelRefusal) lines.push(input.modelRefusal)
  if (input.budget) lines.push(input.budget)
  if (input.completion) lines.push(input.completion)
  if (input.verifyRequired && input.status === "done" && input.verify !== "pass")
    lines.push("task_verify has not passed.")
  return lines
}

// One next step, in the same order the existing gates would refuse work.
export function recommendNext(input: NextInput) {
  if (input.archived) return "Already archived; no further action."
  if (input.frontierWaiting) return input.frontierWaiting
  if (input.status === "blocked")
    return "The worker reported blocked. Clear the block in the task report, then call task_status."
  if (input.status === "needs-decision")
    return "Resolve the decision in the task report, then call task_status."
  if (input.installFail && input.status !== "done")
    return `Dependency install for ${input.id} failed. Fix the install, then call task_worktree again before [impl] or [review].`
  if (input.modelRefusal && input.status !== "done") return input.modelRefusal
  if (input.reviewStale) return `Repeat the stale review for ${input.id} before repair or close.`
  const reviewing = input.status === "done" || input.status === "in-review" || input.reviewStarted
  if (input.reviewOpen && !input.reviewSettled && reviewing) return reviewSend(input)
  if (input.findings === "pending" && (input.reviewSettled || input.status === "done"))
    return `Call task_findings for ${input.id} with confirmed, not-reproduced, or none.`
  if (input.findings === "not-reproduced")
    return `Findings for ${input.id} were not reproduced. Call task_findings with none if the review path is clear.`
  if (input.mandatory) return input.mandatory
  if (input.profileRefusal && input.status !== "done") return input.profileRefusal
  if (input.prep && input.status !== "done" && input.status !== "in-review") return input.prep
  if (input.budget && input.status !== "done" && input.status !== "in-review") return input.budget
  if (input.status === "done" && input.verifyRequired && input.verify !== "pass")
    return `Call task_verify ${input.id}. It must pass before close.`
  if (input.status === "done" && input.completion) return input.completion
  if (input.status === "done") return `Run /chief-check ${input.id} before /chief-close ${input.id}.`
  return input.implement
}

function edgeLine(input: BlockerInput) {
  if (input.archived) return "No active record, so blockedBy is not checked."
  if (input.waiting) return input.waiting
  const open = input.edges.filter((edge) => edge.state !== "completed")
  if (open.length) {
    const reasons = open.map((edge) => edge.state === "pending" ? edge.id : `${edge.id} (${edge.state})`)
    return `blockedBy records ${reasons.join(", ")}. features.frontier is off, so [impl] and [review] can start while these edges are open.`
  }
  if (input.edges.length === 1) return `blockedBy ${input.edges[0].id} is completed.`
  if (input.edges.length) return `blockedBy ${input.edges.map((edge) => edge.id).join(", ")} are completed.`
  return "No blockedBy edges."
}

function reviewSend(input: NextInput) {
  if (!input.reviewAxes) return `Send [review] ${input.id}.`
  const axes = input.pendingAxes?.length ? input.pendingAxes : REVIEW_AXES
  const send = axes.map((axis) => `[review/${axis}] ${input.id}`).join(" and ")
  return `Send ${send}.`
}
