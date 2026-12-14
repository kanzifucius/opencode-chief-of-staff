import { budgetBlocks } from "../store/cost.ts"
import type { Config, DelegateEntry } from "../config/resolve.ts"
import { bugReproduced } from "../tools/bug.ts"
import { mapMaxLines, mapsForPaths, resolveMapRepo } from "../tools/maps.ts"
import { reviewComplete } from "../policy/review.ts"
import { isSimpleSelfImpl, loadLine } from "../tools/sizing.ts"
import type { Store } from "../store/paths.ts"
import { frontierRefusal, loadTask, seamsEmpty, type TaskFile } from "../store/tasks.ts"
import type { ResolvedRoute, RouteInput } from "./labels.ts"

export type GateResult = {
  recorded: TaskFile | undefined
  size: TaskFile["size"]
  rated: TaskFile["complexity"]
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
    (cfg.sizing && (kind === "size" || kind === "gather" || kind === "impl")) ||
    (cfg.complexity && kind === "impl") ||
    ((cfg.briefs || cfg.worktrees) && work)
  if (gated && !task) throw reject(`Put the task id straight after the label, for example "[${label}] billing-fix-invoice short title".`)
  if (kind === "map" && !task)
    throw reject(`Put the repo name straight after the label, for example "[map] app".`)
  const recorded = task && kind !== "map" ? await loadTask(store, task) : undefined
  if (cfg.frontier && task && (kind === "impl" || kind === "review")) {
    const blocked = await frontierRefusal(store, task)
    if (blocked) throw reject(blocked)
  }
  const size = cfg.sizing && gated ? recorded?.size : undefined
  const rated = cfg.complexity && gated && (kind === "impl" || kind === "review") ? recorded?.complexity : undefined
  const notes: string[] = []

  if (cfg.sizing && kind === "size")
    notes.push(`Task id: ${task}. Reply with the paths you read, what you found, and what you ruled out. Do not choose the repo, the size, or the next step.`)
  if (kind === "map") {
    const target = await resolveMapRepo(cfg, store.home, task)
    const cap = mapMaxLines(cfg)
    const wiki = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
    notes.push(
      `Repo: ${target.name} at ${target.path}. Survey its layout and entry points only. Produce a compact map (no code dumps), then call repo_map with repo "${target.name}" and that markdown (at most ${cap} lines; writes ${wiki}/maps/${target.name}.md). Do not choose the next step. A gather does not require this map.`,
    )
  }
  if (cfg.sizing && (kind === "gather" || kind === "impl") && !size && (cfg.lowNeedsSize || rated?.level !== "low"))
    throw reject(`No size recorded for ${task}. If you can name every file the task needs, call task_size yourself; otherwise send scout "[size] ${task}".`)
  if (kind === "gather" && size) {
    if (!size.gather)
      throw reject(`${task} is light (${loadLine(size)}). No gathering; ${cfg.complexity ? "call task_complexity, then send the worker" : "send the worker"}.`)
    if (label !== size.gather) {
      route.relabel(size.gather)
      route.applyMapped(delegates.get(route.label!), true)
    }
    notes.push(`Reply to the chief with the paths you read, what you found, and what you ruled out. Do not write a file. Do not choose the repo, the size, or the next step. Read: ${size.paths.join(", ")}`)
    const maps = await mapsForPaths(cfg, store.home, size.paths)
    if (maps.length)
      notes.push(
        `Navigation maps (read first for orientation only; not evidence): ${maps.map((m) => m.rel).join(", ")}. Use them to choose where to look, then read the task paths above for findings.`,
      )
  }
  if (kind === "impl" && cfg.routing === "profile" && route.label !== "impl") {
    route.relabel("impl")
    route.applyMapped(delegates.get(route.label!), true)
  }
  if (kind === "impl" && cfg.complexity && cfg.routing !== "profile") {
    if (!rated) throw reject(`No complexity recorded for ${task}. Call task_complexity with the task id and your answers.`)
    if (recorded?.stakes !== "low" && recorded?.stakes !== "high")
      throw reject(`No stakes recorded for ${task}. Call task_stakes with low or high.`)
    if (isSimpleSelfImpl(cfg, recorded)) {
      throw reject(
        `${task} is simple (complexity low, stakes low). Implement it yourself in the worktree; do not send a worker.`,
      )
    }
    if (route.label !== `impl/${rated.level}`) {
      route.relabel(`impl/${rated.level}`)
      route.applyMapped(delegates.get(route.label!), true)
    }
    if (cfg.seams && rated.level === "high" && seamsEmpty(recorded?.seams)) {
      throw reject(
        `No test seams recorded for ${task}. Call task_seams (or task_open with seams) with the public boundary a new test observes, then send [impl/high] again.`,
      )
    }
  }
  if (kind === "impl" && cfg.prototype && recorded?.complexity?.design_choice && !recorded.prototype?.trim()) {
    throw reject(
      `Design choice is still open for ${task}. Settle it in the grill and call task_complexity with design_choice false, or record the runnable answer with task_prototype, then send [impl] again.`,
    )
  }
  if (kind === "impl" && cfg.bugLoop && recorded?.kind === "bug" && !(await bugReproduced(store, recorded))) {
    throw reject(
      `Bug ${task} has no failing Done when command yet. Call task_verify so Done when fails, or run one Done when command and call task_bug_loop with that command, then send [impl] again.`,
    )
  }
  const axesStarted = Boolean(recorded?.reviewStandards || recorded?.reviewSpec || recorded?.status === "in-review")
  if (cfg.reviewAxes && repair && axesStarted && !reviewComplete(recorded))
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
    profileRouting: cfg.routing === "profile",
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
  return { recorded, size, rated, notes }
}
