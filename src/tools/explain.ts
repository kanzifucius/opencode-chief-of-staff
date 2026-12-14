import type { Config } from "../config/resolve.ts"
import { completionBlock } from "../policy/completion.ts"
import { axesToSend, blockerLines, recommendNext, reviewRuleLines, type ExplainReview } from "../policy/explain.ts"
import { finishVerifyRequired, mandatoryBlock, reviewComplete, reviewRequired, reviewSettled } from "../policy/finish.ts"
import { modelMismatchFact, routingLines } from "../routing/explain.ts"
import { activeProfileName } from "../routing/profile-command.ts"
import { budgetBlocks } from "../store/cost.ts"
import { workflowEvents } from "../store/events.ts"
import { listTaskHistory } from "../store/history.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import { dependencyIndex, frontierRefusal, listTasks, loadTask, type TaskFile } from "../store/tasks.ts"
import { bugReproduced } from "./bug.ts"
import { implementNextLine } from "./sizing.ts"

export const EXPLAIN_USAGE = "Usage: /chief-explain <task-id>"

export async function taskExplain(cfg: Config, store: Store, text: string, sessionID: string) {
  const parsed = parseExplainArgs(text)
  if (!parsed.ok) return parsed.error
  const id = parsed.task
  const active = await loadTask(store, id)
  const archived = active ? undefined : (await listTaskHistory(store, id))[0]
  if (!active && !archived) return `No active or archived task for ${id}. Check the task id.`
  const sessionProfile = await activeProfileName(cfg, store, sessionID)
  if (!active) return renderArchived(cfg, store, id, archived!, sessionProfile)
  return renderActive(cfg, store, active, sessionProfile)
}

function parseExplainArgs(text: string): { ok: true; task: string } | { ok: false; error: string } {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  if (tokens.length !== 1 || !isTaskId(tokens[0])) return { ok: false, error: EXPLAIN_USAGE }
  return { ok: true, task: tokens[0] }
}

async function renderActive(cfg: Config, store: Store, task: TaskFile, sessionProfile: string) {
  const files = await listTasks(store)
  const deps = await dependencyIndex(store, files)
  const waiting = cfg.frontier ? await frontierRefusal(store, task.task) : undefined
  const review = reviewView(task)
  const open = Boolean(reviewRequired() && !reviewComplete(task))
  const verifyRequired = finishVerifyRequired(task)
  const mandatory = mandatoryBlock(task)
  const completion = completionBlock(task, cfg.completionRequirements)
  const mismatch = modelMismatchFact(task, cfg.strictActual)
  const budget = budgetBlocks({ label: "impl", description: "", spend: task.spend, budgetUsd: cfg.taskBudgetUsd })
  const routing = routingLines(cfg, sessionProfile, task, routingNotes(mismatch, await latestRouting(store, task.task)))
  const prep = await prepStep(cfg, store, task)
  const implement = task.complexity
    ? implementNextLine(cfg, task.task, task.complexity.level, task.stakes).replace(/^Next: /, "")
    : `Send worker "[impl] ${task.task}".`
  const action = recommendNext({
    id: task.task,
    archived: false,
    status: task.status,
    frontierWaiting: waiting,
    installFail: task.install === "fail",
    modelRefusal: mismatch.blocks ? mismatch.line : undefined,
    reviewStale: task.reviewStale,
    reviewOpen: open,
    reviewAxes: cfg.reviewAxes,
    pendingAxes: axesToSend(task),
    reviewStarted: Boolean(task.review || task.reviewStandards || task.reviewSpec || task.reviewStale || task.status === "in-review"),
    findings: task.findings,
    reviewSettled: reviewSettled(task),
    mandatory,
    profileRefusal: routing.refusal,
    prep,
    budget,
    verify: task.verify,
    verifyRequired,
    completion,
    implement,
  })
  return render({
    heading: heading(task.task, task.title, task.status),
    blockers: blockerLines({
      archived: false,
      waiting,
      edges: deps.describe(task),
      status: task.status,
      reviewStale: task.reviewStale,
      reviewOpen: open,
      findings: task.findings,
      mandatory,
      installFail: task.install === "fail",
      modelRefusal: mismatch.blocks ? mismatch.line : undefined,
      budget,
      completion,
      verifyRequired,
      verify: task.verify,
    }),
    rules: reviewRuleLines(review, cfg.reviewAxes),
    routing: routing.lines,
    next: withRoute(action, implement, routing),
  })
}

async function renderArchived(
  cfg: Config,
  store: Store,
  id: string,
  task: NonNullable<Awaited<ReturnType<typeof listTaskHistory>>>[number],
  sessionProfile: string,
) {
  const review = reviewView(task)
  const open = Boolean(reviewRequired() && !reviewComplete(review))
  const verifyRequired = finishVerifyRequired()
  const mandatory = mandatoryBlock(review)
  const completion = completionBlock({ ...review, task: id, ac: task.ac }, cfg.completionRequirements)
  const routing = routingLines(cfg, sessionProfile, undefined, await latestRouting(store, id))
  return render({
    heading: heading(id, task.title, `archived (${task.terminal})`),
    blockers: blockerLines({
      archived: true,
      edges: [],
      reviewStale: task.reviewStale,
      reviewOpen: open,
      findings: task.findings,
      mandatory,
      completion,
      verifyRequired,
      verify: task.verify,
    }),
    rules: reviewRuleLines(review, cfg.reviewAxes),
    routing: routing.lines,
    next: recommendNext({ id, archived: true, implement: "" }),
  })
}

function render(input: { heading: string; blockers: string[]; rules: string[]; routing: string[]; next: string }) {
  return [
    input.heading,
    "",
    "Blockers:",
    ...input.blockers,
    "",
    "Review rules:",
    ...input.rules,
    "",
    "Routing:",
    ...input.routing,
    "",
    `Next: ${input.next}`,
  ].join("\n")
}

function heading(id: string, title: string | undefined, state: string) {
  const name = title && title !== id ? `${id} — ${title}` : id
  return `${name}: ${state}`
}

function reviewView(task: ExplainReview): ExplainReview {
  return {
    review: task.review,
    reviewStandards: task.reviewStandards,
    reviewSpec: task.reviewSpec,
    reviewStale: task.reviewStale,
    findings: task.findings,
    reviewFindings: task.reviewFindings,
    verify: task.verify,
  }
}

function routingNotes(
  mismatch: ReturnType<typeof modelMismatchFact>,
  latest: string[],
) {
  const notes = [...latest]
  if (!mismatch.blocks && mismatch.line) notes.unshift(mismatch.line)
  return notes
}

async function latestRouting(store: Store, task: string) {
  const events = await workflowEvents(store, task)
  const event = [...events].reverse().find((item) => item.kind === "routing")
  const reason = event?.reasons.find(Boolean)?.replace(/\s+/g, " ").trim()
  return reason ? [`Latest routing event: ${reason}`] : []
}

async function prepStep(cfg: Config, store: Store, task: TaskFile) {
  const rated = task.complexity
  if (cfg.sizing && !task.size && (cfg.lowNeedsSize || rated?.level !== "low"))
    return `No size recorded for ${task.task}. If you can name every file the task needs, call task_size yourself; otherwise send scout "[size] ${task.task}".`
  if (cfg.complexity && !rated) return `Call task_complexity for ${task.task}.`
  if (cfg.prototype && rated?.design_choice && !task.prototype?.trim())
    return `Design choice is still open for ${task.task}. Settle it in the grill and call task_complexity with design_choice false, or record the runnable answer with task_prototype, then send [impl] again.`
  if (cfg.bugLoop && task.kind === "bug" && !(await bugReproduced(store, task)))
    return `Bug ${task.task} has no failing Done when command yet. Call task_verify so Done when fails, or run one Done when command and call task_bug_loop with that command, then send [impl] again.`
}

function withRoute(action: string, implement: string, routing: ReturnType<typeof routingLines>) {
  if (action !== implement || !routing.nextProfile || routing.nextProfile === routing.onProfile) return action
  return `${action} The next implement or escalate uses ${routing.nextProfile}.`
}
