import { budgetBlocks } from "../store/cost.ts"
import type { Config, DelegateEntry } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { bugReproduced } from "../tools/bug.ts"
import { mapMaxLines, resolveMapRepo } from "../tools/maps.ts"
import { reviewSettled } from "../policy/review.ts"
import type { Store } from "../store/paths.ts"
import { frontierRefusal, loadTask, type TaskFile } from "../store/tasks.ts"
import type { ResolvedRoute, RouteInput } from "./labels.ts"

export type GateResult = {
  recorded: TaskFile | undefined
  notes: string[]
}

// Ordered routing gates. Refusal strings match the previous inline router.
export async function applyRouteGates(
  cfg: Config,
  store: Store,
  input: RouteInput,
  route: ResolvedRoute,
  delegates: Map<string, DelegateEntry>,
  reject: (message: string) => Error,
): Promise<GateResult> {
  const label = route.label
  const task = route.task
  const kind = route.kind
  const work = route.work
  const repair = route.repair
  const gated =
    (kind === "impl") ||
    ((cfg.briefs || cfg.worktrees) && work)
  if (gated && !task) throw reject(`Put the task id straight after the label, for example "[${label}] billing-fix-invoice short title".`)
  if (kind === "map" && !task)
    throw reject(`Put the repo name straight after the label, for example "[map] app".`)
  const recorded = task && kind !== "map" ? await loadTask(store, task) : undefined
  if (cfg.frontier && task && (kind === "impl" || kind === "review")) {
    const blocked = await frontierRefusal(store, task)
    if (blocked) throw reject(blocked)
  }
  const notes: string[] = []

  if (kind === "map") {
    const target = await resolveMapRepo(cfg, store.home, task)
    const cap = mapMaxLines(cfg)
    const wiki = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
    notes.push(renderTemplate("handoff/map.md", { name: target.name, path: target.path, cap, wiki }))
  }
  if (kind === "impl" && route.label !== "impl") {
    route.relabel("impl")
    route.applyMapped(delegates.get(route.label!), true)
  }
  if (kind === "impl" && cfg.bugLoop && recorded?.kind === "bug" && !(await bugReproduced(store, recorded))) {
    throw reject(
      `Bug ${task} has no failing Done when command yet. Call task_verify so Done when fails, or run one Done when command and call task_bug_loop with that command, then send [impl] again.`,
    )
  }
  if (repair && recorded?.reviewStale) throw reject(`Stale review for ${task}. Implementation changed or cannot be checked. Repeat the review before repair.`)
  const axesStarted = Boolean(recorded?.reviewStandards || recorded?.reviewSpec || recorded?.status === "in-review")
  if (cfg.reviewAxes && repair && axesStarted && !reviewSettled(recorded))
    throw reject(
      `Review axes for ${task} are still open. Send the missing [review/standards] or [review/spec], then call task_findings before a repair [impl/*].`,
    )
  if (repair && recorded?.findings === "pending")
    throw reject(
      `Findings for ${task} are unconfirmed. Send scout "[lookup] ${task}" to re-read the cited paths (or run a cheap check), then call task_findings with confirmed and citations, not-reproduced, or none.`,
    )
  if (repair && recorded?.findings === "not-reproduced")
    throw reject(`Findings for ${task} were not reproduced. Do not escalate or repair from them. Call task_findings with none if the review path is clear.`)
  if (work && cfg.installDeps && recorded?.install === "fail") {
    const cmd = recorded.installCommand ? ` (${recorded.installCommand})` : ""
    const detail = recorded.installDetail ? ` Last error: ${recorded.installDetail}` : ""
    throw reject(
      `Dependency install for ${task} failed${cmd}.${detail} Fix the install, then call task_worktree again so installDeps can retry before [impl/*] or [review].`,
    )
  }

  const overBudget = budgetBlocks({
    label: route.label,
    description: input.description,
    spend: recorded?.spend,
    budgetUsd: cfg.taskBudgetUsd,
  })
  if (overBudget) throw reject(overBudget)
  if (
    cfg.strictActual === "refuse" &&
    recorded?.modelMatch === "mismatch" &&
    (work || kind === "escalate" || kind === "impl" || kind === "review")
  ) {
    throw reject(
      `Model mismatch for ${task}: requested ${recorded.model ?? "(none)"}, actual ${recorded.modelActual ?? "(unknown)"}. Fix the route or set models.strictActual to flag/off before continuing.`,
    )
  }
  return { recorded, notes }
}
