import {
  reconcileProject,
  type Reconciliation,
  type ReconciliationRemedy,
} from "../store/reconcile.ts"
import type { Store } from "../store/paths.ts"
import type { Config } from "../config/resolve.ts"
import { renderLayoutDrift, worktreeLayoutDrift } from "../store/worktrunk-layout.ts"

export const DOCTOR_USAGE = "Usage: /chief doctor"

const doctorUrgencies = ["now", "soon", "later"] as const
type DoctorUrgency = (typeof doctorUrgencies)[number]

const HEALTHY = "Project is consistent. No recovery actions."

/**
 * Read-only project check. Groups reconcileProject findings by urgency and does not repair them.
 * Extra arguments are refused before the comparison, so a repair-shaped flag changes nothing.
 */
export async function projectDoctor(store: Store, text = "", cfg?: Config) {
  if (text.trim()) return `${DOCTOR_USAGE}\nThe command takes no arguments and does not change files.`
  const drift = cfg ? (await worktreeLayoutDrift(cfg, store.home)).map(renderLayoutDrift) : []
  return renderDoctor(await reconcileProject(store), drift)
}

export function renderDoctor(reconciliation: Reconciliation, warnings: string[] = []) {
  if (reconciliation.findings.length === 0) {
    return warnings.length ? [HEALTHY, "", "Worktree layout", ...warnings.map((item) => `- ${item}`)].join("\n") : HEALTHY
  }
  const ordered = reconciliation.findings
    .map((finding, index) => ({ finding, index, ...place(finding.remedy) }))
    .sort((a, b) => {
      const urgency = doctorUrgencies.indexOf(a.urgency) - doctorUrgencies.indexOf(b.urgency)
      if (urgency !== 0) return urgency
      if (a.rank !== b.rank) return a.rank - b.rank
      return a.index - b.index
    })
  const count = ordered.length
  const lines = [`${count} recovery action${count === 1 ? "" : "s"}. Nothing was changed.`]
  for (const urgency of doctorUrgencies) {
    const group = ordered.filter((item) => item.urgency === urgency)
    if (!group.length) continue
    lines.push("", heading(urgency), ...group.map((item) => `- ${item.finding.summary}`))
  }
  if (warnings.length) lines.push("", "Worktree layout", ...warnings.map((item) => `- ${item}`))
  return lines.join("\n")
}

function place(remedy: ReconciliationRemedy): { urgency: DoctorUrgency; rank: number } {
  switch (remedy) {
    case "resume-closure":
      return { urgency: "now", rank: 0 }
    case "reassociate-worktree":
      return { urgency: "soon", rank: 0 }
    case "reconcile-dependency":
      return { urgency: "soon", rank: 1 }
    case "rebuild-checklist":
      return { urgency: "soon", rank: 2 }
    case "resolve-orphan":
      return { urgency: "later", rank: 0 }
    default: {
      const never: never = remedy
      return never
    }
  }
}

function heading(urgency: DoctorUrgency) {
  switch (urgency) {
    case "now":
      return "Now"
    case "soon":
      return "Soon"
    case "later":
      return "Later"
    default: {
      const never: never = urgency
      return never
    }
  }
}
