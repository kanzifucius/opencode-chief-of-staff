import type { Run } from "../store/runs.ts"
import { reviewAxisOf } from "./review.ts"

export const checkKinds = ["tests", "types", "criterion", "review", "revision", "manual"] as const
export type Check = {
  kind: typeof checkKinds[number]
  name: string
  outcome: "passed" | "failed"
}

type Evidence = Check & { task: string; runId: Run["runId"]; source: "reported" | "observed" }

type EvidenceRun = Pick<Run, "task" | "runId" | "label" | "reviewRevision" | "outcome"> & { result?: Pick<NonNullable<Run["result"]>, "checks"> }

export function completionEvidence(run: EvidenceRun): Evidence[] {
  const { task, runId, reviewRevision, outcome } = run
  if (!task) return []
  const items: Evidence[] = (run.result?.checks ?? []).map(check => ({ ...check, task, runId, source: "reported" }))
  if (reviewRevision) items.push({ task, runId, source: "observed", kind: "revision", name: reviewRevision, outcome: "passed" })
  const axis = reviewAxisOf(run.label)
  if (axis && outcome) items.push({ task, runId, source: "observed", kind: "review", name: axis,
    outcome: outcome === "passed" ? "passed" : "failed" })
  return items
}

export function missingEvidence(run: EvidenceRun, requirements: Pick<Evidence, "kind" | "name" | "source">[]) {
  const items = completionEvidence(run)
  return requirements.flatMap(({ kind, name, source }) => {
    const matches = items.filter(item => item.kind === kind && item.name === name && item.source === source)
    if (matches.length && matches.every(item => item.outcome === "passed")) return []
    return [`${run.task}/${run.runId}: ${source} ${kind} (${name}) ${matches.length ? "failed" : "missing"}.`]
  })
}
