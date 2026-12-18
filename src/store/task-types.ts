import type { TaskSpend } from "./cost.ts"
import type { ModelMatch } from "../config/model-cert.ts"

export const terminalStates = ["completed", "cancelled", "abandoned", "superseded"] as const
export type TerminalState = typeof terminalStates[number]

export type InstallStatus = "pass" | "fail" | "skipped"
export const isInstallStatus = (value: string): value is InstallStatus =>
  value === "pass" || value === "fail" || value === "skipped"

export type ReviewFinding = {
  id: string
  severity: "mandatory" | "advisory"
  category: string
  location: string
  description: string
  resolution: "open" | "fixed" | "exception"
  reason?: string
  // The review axis that raised it: standards, spec, or review for an unsplit review.
  axis?: "standards" | "spec" | "review"
}

export type TaskStatus = "queued" | "running" | "blocked" | "needs-decision" | "in-review" | "done"

export type PrStatus = "done" | "blocked" | "needs-decision"

// Consequence of a mistake, a property of the task, not of its size.

// After a review finishes, findings stay pending until the chief confirms or clears them.
export type Findings = "pending" | "confirmed" | "not-reproduced" | "none"

export const verdicts = ["stale", "pending", "running", "passed", "changes-requested", "inconclusive", "failed", "finished"] as const
export type ReviewVerdict = typeof verdicts[number]

export type TaskFile = {
  task: string
  status: TaskStatus
  execution?: "queued" | "running" | "done"
  assurance?: "idle" | "in-review" | "finished"
  intervention?: "blocked" | "needs-decision" | "none"
  repo?: string
  worktree?: string
  branch?: string
  // The ref and commit the worktree branched from. task_status compares against baseCommit.
  base?: string
  baseCommit?: string
  // Bound child OpenCode session id (runtime), when a worker/reviewer is attached.
  session?: string
  // Session file key (slug or first OpenCode id) whose sessions/<key>.md checklist is generated from this task.
  sessionKey?: string
  // Per-task Done when / AC (authoritative). The session checklist renders these; do not edit them only on the session.
  doneWhen?: string
  ac?: string
  // Task ids that must be done before this task is on the ready frontier. Not the worker-reported `blocked` status.
  blockedBy?: string[]
  // The label of the child session bound to this task, for example impl/low or review.
  label?: string
  // Set when a high task's review has finished in its worktree.
  reviewRevision?: string
  standardsRevision?: string
  specRevision?: string
  reviewStale?: boolean
  // Set by task_review_skip: the chief judged the task low risk and recorded why. Review counts as settled.
  reviewSkipped?: string
  reviewSkippedAt?: string
  review?: "finished"
  reviewStandards?: ReviewVerdict
  reviewStandardsSession?: string
  reviewSpecSession?: string
  reviewSpec?: ReviewVerdict
  // What the router last chose for this task: tier, model, dispatched agent, and any label correction.
  // Profile role stored by the route: scout, worker, reviewer, or prCreator. An old task file may still hold a tier name.
  tier?: string
  /** Requested model ref from the last route (`provider/id` or `provider/id#variant`). */
  model?: string
  /** Model the host reported for the last child run (session, message, or live capture). */
  modelActual?: string
  /** Underlying model id after alias resolution (`Model.Info.modelID`). */
  modelResolved?: string
  /** Whether requested and actual match after alias normalisation. */
  modelMatch?: ModelMatch
  agent?: string
  corrected?: string
  /** Profile name used for the last profile-routed implement, escalate or review. */
  routeProfile?: string
  /** True after a failed verify has already moved the next implement or escalate to the next profile. */
  profileAdvanced?: boolean
  // Finding check after review: pending until confirmed, not-reproduced, or none (approve / no repair).
  findings?: Findings
  completionRuns?: import("../policy/completion.ts").CompletionRuns
  reviewFindings?: ReviewFinding[]
  // Mechanical Done when: run via task_verify.
  verify?: "pass" | "fail"
  verifyDetail?: string
  // bug marks a defect. Omitted kind is a feature task and keeps today's implement path.
  kind?: "bug"
  // Test seams beside Done when. A string is stored as written. A list is named boundaries.
  seams?: Seams
  // Cumulative child-session spend from the host (tokens + USD). Updated on idle / after a run finishes.
  spend?: TaskSpend
  // Dependency install after task_worktree when installDeps is on: pass, fail, or skipped (no command).
  install?: InstallStatus
  // The command that was run (or would have been), for the task record and refusal messages.
  installCommand?: string
  // Truncated install output or failure detail.
  installDetail?: string
  // Open pull request recorded by task_pr (metadata only; status stays done when work is finished).
  prUrl?: string
  prNumber?: number
  prDraft?: boolean
  prAt?: string
  // True when the branch was pushed but gh create failed or was skipped.
  branchPushed?: boolean
  prStatus?: PrStatus // Delivery outcome, independent of execution.
  title?: string
  updated: string
}

export type NamedSeam = { name: string; catches: string; misses: string }
export type Seams = string | NamedSeam[]
