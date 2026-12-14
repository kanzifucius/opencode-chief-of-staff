import { workflowEvents, type WorkflowEvent } from "./events.ts"
import { listTaskHistory, taskGeneration, type TerminalTask } from "./history.ts"
import type { Store } from "./paths.ts"
import { reconcileProject, type ReconciliationFinding } from "./reconcile.ts"
import {
  findSessionBrief,
  listSessionBriefs,
  oneLine,
  taskBoundToBrief,
  type BriefDecision,
  type SessionBrief,
} from "./session-codec.ts"
import { listTasks } from "./tasks.ts"
import {
  resolveDependencies,
  terminalStates,
  type TaskFile,
  type TaskStatus,
  type TerminalState,
} from "./task-domain.ts"

export type ContinuationAction = "resume-close" | "continue" | "start" | "review" | "decide"

export type ContinuationStep = {
  task: string
  action: ContinuationAction
}

export type ResumeAttempt = {
  task: string
  title: string
  /** 1-based, oldest attempt of this task first. */
  number: number
  state: "completed" | "cancelled" | "abandoned" | "superseded" | "interrupted"
  /** True when reconcileProject reported an interrupted close for this live generation. */
  resumeClose: boolean
  summary: string
}

export type ReadyWork = {
  task: string
  title: string
  status: TaskStatus
  summary: string
}

export type SessionContinuation = {
  /** Brief file key. Empty when the work has no session brief. */
  session: string
  slug?: string
  title: string
  status: "open" | "closed" | "unbound"
  chats: string[]
  goal?: string
  decisions: BriefDecision[]
  completed: ResumeAttempt[]
  interrupted: ResumeAttempt[]
  /** Cancelled, abandoned, or superseded attempts. Not ready to start again. */
  closed: ResumeAttempt[]
  ready: ReadyWork[]
}

export type ContinuationPlan = {
  /** True when a focus was given and no brief matches it. */
  missing: boolean
  sessions: SessionContinuation[]
  /** Interrupted work first, then ready work that is not already interrupted. */
  continueWith: ContinuationStep[]
  /** Completed tasks and closed attempts the recommendation refuses to start again. */
  doNotRepeat: string[]
  /** reconcileProject finding count. This plan does not apply them. */
  recovery: number
  recommendation: string
}

type Built = {
  number: number
  task: string
  title: string
  active?: TaskFile
  archive?: TerminalTask
  events: WorkflowEvent[]
}

type Ranked = ContinuationStep & { rank: number; session: number }

/**
 * Read-only reconstruction across session briefs. Recommends what to continue and
 * which completed work not to repeat. Does not attach a chat, write, or repair.
 * Calls reconcileProject and does not apply its remedies.
 */
export async function recommendContinuation(store: Store, focus?: string): Promise<ContinuationPlan> {
  const briefs = await listSessionBriefs(store)
  if (focus) {
    const brief = await findSessionBrief(store, focus)
    if (!brief) return emptyPlan(true)
    return planFrom(store, briefs, [brief], false)
  }
  const open = briefs.filter((brief) => brief.status === "open").sort((a, b) => a.session.localeCompare(b.session))
  return planFrom(store, briefs, open, true)
}

function emptyPlan(missing: boolean): ContinuationPlan {
  return {
    missing,
    sessions: [],
    continueWith: [],
    doNotRepeat: [],
    recovery: 0,
    recommendation: missing ? "" : "Nothing to continue. No open session brief. Nothing was changed.",
  }
}

async function planFrom(store: Store, briefs: SessionBrief[], selected: SessionBrief[], includeUnbound: boolean) {
  const tasks = await listTasks(store)
  const history = (await listTaskHistory(store)).filter(isArchive)
  const events = await workflowEvents(store)
  const reconciliation = await reconcileProject(store)
  const closures = closureSummaries(reconciliation.findings)
  const revisions = await liveRevisions(store, tasks)
  const deps = resolveDependencies(tasks, history)
  const byTask = groupEvents(events)
  const byId = new Map(tasks.map((task) => [task.task, task]))
  const sessions = selected.map((brief) =>
    sectionFor(brief, idsFor(brief, tasks, history, briefs), byId, history, byTask, revisions, closures, deps))
  if (includeUnbound) {
    const used = new Set(selected.flatMap((brief) => idsFor(brief, tasks, history, briefs)))
    const unbound = unboundSection(tasks, history, briefs, used, byTask, revisions, closures, deps)
    if (unbound) sessions.push(unbound)
  }
  const { continueWith, doNotRepeat, recommendation } = advise(sessions)
  return {
    missing: false,
    sessions,
    continueWith,
    doNotRepeat,
    recovery: reconciliation.findings.length,
    recommendation,
  }
}

function sectionFor(
  brief: SessionBrief,
  ids: string[],
  byId: Map<string, TaskFile>,
  history: TerminalTask[],
  byTask: Map<string, WorkflowEvent[]>,
  revisions: Map<string, string>,
  closures: Map<string, string>,
  deps: ReturnType<typeof resolveDependencies>,
): SessionContinuation {
  const section = blankSection({
    session: brief.session,
    slug: brief.slug,
    title: brief.title,
    status: brief.status,
    chats: brief.sessions,
    goal: oneLine(brief.goal ?? "") || undefined,
    decisions: [...brief.decisions].sort((a, b) => a.n - b.n || a.date.localeCompare(b.date)),
  })
  fill(section, ids, byId, (id) => archivesFor(id, brief, history), byTask, revisions, closures, deps)
  return section
}

function unboundSection(
  tasks: TaskFile[],
  history: TerminalTask[],
  briefs: SessionBrief[],
  used: Set<string>,
  byTask: Map<string, WorkflowEvent[]>,
  revisions: Map<string, string>,
  closures: Map<string, string>,
  deps: ReturnType<typeof resolveDependencies>,
) {
  const ids = new Set<string>()
  for (const task of tasks) {
    if (used.has(task.task) || ownedTask(task, briefs)) continue
    ids.add(task.task)
  }
  for (const record of history) {
    if (used.has(record.task) || (record.briefSession && briefs.some((brief) => ownedRef(brief, record.briefSession)))) continue
    ids.add(record.task)
  }
  if (!ids.size) return
  const section = blankSection({
    session: "",
    title: "No session brief",
    status: "unbound",
    chats: [],
  })
  const byId = new Map(tasks.map((task) => [task.task, task]))
  const loose = (id: string) => history.filter((record) => record.task === id && (!record.briefSession || !briefs.some((brief) => ownedRef(brief, record.briefSession))))
  fill(section, [...ids], byId, loose, byTask, revisions, closures, deps)
  if (!section.completed.length && !section.interrupted.length && !section.closed.length && !section.ready.length) return
  return section
}

function fill(
  section: SessionContinuation,
  ids: string[],
  byId: Map<string, TaskFile>,
  archivesOf: (id: string) => TerminalTask[],
  byTask: Map<string, WorkflowEvent[]>,
  revisions: Map<string, string>,
  closures: Map<string, string>,
  deps: ReturnType<typeof resolveDependencies>,
) {
  const interrupted = new Set<string>()
  for (const id of [...ids].sort()) {
    const active = byId.get(id)
    const events = byTask.get(id) ?? []
    const attempts = buildAttempts(active, archivesOf(id), active ? revisions.get(id) : undefined)
    assignEvents(attempts, events)
    const live = active ? attempts.find((attempt) => attempt.active) : closures.has(id) ? attempts.at(-1) : undefined
    for (const attempt of attempts) {
      const placed = placeAttempt(attempt, attempt === live, closures.get(id), events)
      if (!placed) continue
      if (placed.state === "interrupted") {
        section.interrupted.push(placed)
        interrupted.add(placed.task)
      } else if (placed.state === "completed") section.completed.push(placed)
      else section.closed.push(placed)
    }
    if (active && active.status !== "done" && !interrupted.has(id) && deps.ready(active))
      section.ready.push(readyWork(active))
  }
}

function blankSection(seed: Omit<SessionContinuation, "decisions" | "completed" | "interrupted" | "closed" | "ready"> & { decisions?: BriefDecision[] }): SessionContinuation {
  return { ...seed, decisions: seed.decisions ?? [], completed: [], interrupted: [], closed: [], ready: [] }
}

function idsFor(brief: SessionBrief, tasks: TaskFile[], history: TerminalTask[], briefs: SessionBrief[]) {
  const ids = new Set<string>()
  for (const task of tasks) if (taskBoundToBrief(task, brief)) ids.add(task.task)
  for (const record of history) if (ownedRef(brief, record.briefSession)) ids.add(record.task)
  for (const entry of brief.tasks) {
    const task = tasks.find((item) => item.task === entry.id)
    if (task && task.briefSession && !taskBoundToBrief(task, brief)) continue
    const records = history.filter((record) => record.task === entry.id)
    const foreign = records.some((record) => record.briefSession && !ownedRef(brief, record.briefSession) && briefs.some((other) => ownedRef(other, record.briefSession)))
    if (foreign && !(task && taskBoundToBrief(task, brief))) continue
    if (task || records.length) ids.add(entry.id)
  }
  return [...ids]
}

function archivesFor(id: string, brief: SessionBrief, history: TerminalTask[]) {
  return history.filter((record) => record.task === id && (!record.briefSession || ownedRef(brief, record.briefSession)))
}

function ownedTask(task: TaskFile, briefs: SessionBrief[]) {
  return briefs.some((brief) => taskBoundToBrief(task, brief))
}

function ownedRef(brief: SessionBrief, ref: string | undefined) {
  if (!ref) return false
  return ref === brief.session || ref === brief.slug || brief.sessions.includes(ref)
}

function isArchive(record: TerminalTask): record is TerminalTask {
  return typeof record.task === "string" && typeof record.closedAt === "string" && typeof record.revision === "string" &&
    isTerminal(record.terminal)
}

function isTerminal(value: string): value is TerminalState {
  return (terminalStates as readonly string[]).includes(value)
}

function closureSummaries(findings: ReconciliationFinding[]) {
  const closures = new Map<string, string>()
  for (const finding of findings) {
    if (finding.remedy === "resume-closure" && finding.task && !closures.has(finding.task))
      closures.set(finding.task, finding.summary)
  }
  return closures
}

async function liveRevisions(store: Store, tasks: TaskFile[]) {
  const revisions = new Map<string, string>()
  await Promise.all(tasks.map(async (task) => {
    revisions.set(task.task, (await taskGeneration(store, task.task)).revision)
  }))
  return revisions
}

function groupEvents(events: WorkflowEvent[]) {
  const byTask = new Map<string, WorkflowEvent[]>()
  for (const event of events) {
    const list = byTask.get(event.task) ?? []
    list.push(event)
    byTask.set(event.task, list)
  }
  return byTask
}

function buildAttempts(active: TaskFile | undefined, archives: TerminalTask[], revision?: string) {
  const ordered = [...archives].sort((a, b) => a.closedAt.localeCompare(b.closedAt) || a.revision.localeCompare(b.revision))
  const attempts: Built[] = ordered.map((archive) => ({
    number: 0,
    task: archive.task,
    title: active?.title || archive.title || archive.task,
    archive,
    events: [],
  }))
  if (active) {
    let match = -1
    if (revision) {
      for (let i = 0; i < attempts.length; i++) {
        if (attempts[i].archive?.revision === revision) match = i
      }
    }
    if (match >= 0) {
      attempts[match].active = active
      if (active.title) attempts[match].title = active.title
    } else {
      attempts.push({ number: 0, task: active.task, title: active.title || active.task, active, events: [] })
    }
  }
  attempts.forEach((attempt, index) => {
    attempt.number = index + 1
  })
  return attempts
}

// A close event can be written just after closedAt and still belongs to the attempt it closed.
function assignEvents(attempts: Built[], events: WorkflowEvent[]) {
  const fenced = attempts.filter((attempt) => attempt.archive)
  let start = 0
  for (let i = 0; i < fenced.length; i++) {
    const archive = fenced[i].archive
    if (!archive) continue
    const nextClosed = fenced[i + 1]?.archive?.closedAt
    let end = start
    while (end < events.length && events[end].timestamp <= archive.closedAt) end++
    while (end < events.length && isCloseSpill(events[end], archive, nextClosed)) end++
    fenced[i].events = events.slice(start, end)
    start = end
  }
  const rest = events.slice(start)
  const trailing = attempts.find((attempt) => !attempt.archive)
  if (trailing) trailing.events = rest
  else if (fenced.length) fenced[fenced.length - 1].events.push(...rest)
}

function isCloseSpill(event: WorkflowEvent, archive: TerminalTask, nextClosed?: string) {
  return !event.runId && event.kind === "lifecycle" && event.action === archive.terminal &&
    event.timestamp >= archive.closedAt && (!nextClosed || event.timestamp < nextClosed)
}

function placeAttempt(attempt: Built, live: boolean, closure: string | undefined, events: WorkflowEvent[]): ResumeAttempt | undefined {
  if (live && closure) return interrupted(attempt, true, `${label(attempt)} — ${closure} Continue by resuming the close. Do not repeat the work.`)
  const later = attempt.archive ? openRuns(attempt, events, attempt.archive.closedAt) : openRuns(attempt, events)
  if (live && later.length) return interrupted(attempt, false, runSummary(attempt, later))
  if (attempt.archive && (attempt.active || !live)) return finished(attempt, attempt.archive)
  if (!live || !attempt.active) return
  if (attempt.active.status === "done") return doneAttempt(attempt)
  if ((attempt.active.status === "running" || attempt.active.status === "in-review") && !hasSettledRun(attempt))
    return interrupted(attempt, false, `${label(attempt)} is ${attempt.active.status} and has no finished run. Continue this attempt. Do not start another.`)
}

function hasSettledRun(attempt: Built) {
  return attempt.events.some((event) => event.runId && (event.action === "submitted" || event.action === "finished"))
}

function finished(attempt: Built, archive: TerminalTask): ResumeAttempt {
  const state = archive.terminal
  const summary = state === "completed"
    ? `${label(attempt)} — completed at ${archive.closedAt}.${archive.outcome ? ` Outcome: ${archive.outcome}.` : ""} Do not repeat.`
    : `${label(attempt)} — closed as ${state} at ${archive.closedAt}. Do not repeat.`
  return { task: attempt.task, title: attempt.title, number: attempt.number, state, resumeClose: false, summary }
}

function doneAttempt(attempt: Built): ResumeAttempt {
  return {
    task: attempt.task,
    title: attempt.title,
    number: attempt.number,
    state: "completed",
    resumeClose: false,
    summary: `${label(attempt)} — done. Do not repeat.`,
  }
}

function interrupted(attempt: Built, resumeClose: boolean, summary: string): ResumeAttempt {
  return {
    task: attempt.task,
    title: attempt.title,
    number: attempt.number,
    state: "interrupted",
    resumeClose,
    summary,
  }
}

function runSummary(attempt: Built, runs: string[]) {
  const names = join(runs, "and")
  return `${label(attempt)} — started in ${names} and has no submit. Continue this attempt. Do not start another.`
}

function label(attempt: Built) {
  const title = attempt.title !== attempt.task ? ` (${attempt.title})` : ""
  return `${attempt.task}${title} attempt ${attempt.number}`
}

function openRuns(attempt: Built, events: WorkflowEvent[], after?: string) {
  const ids: string[] = []
  for (const event of attempt.events) {
    if (event.action !== "started" || !event.runId) continue
    if (after && event.timestamp <= after) continue
    if (settled(event, events)) continue
    if (!ids.includes(event.runId)) ids.push(event.runId)
  }
  return ids
}

function settled(start: WorkflowEvent, events: WorkflowEvent[]) {
  return events.some((event) => event.runId === start.runId && (event.action === "submitted" || event.action === "finished") &&
    (event.timestamp > start.timestamp || (event.timestamp === start.timestamp && event.eventId > start.eventId)))
}

function readyWork(task: TaskFile): ReadyWork {
  const name = task.title && task.title !== task.task ? `${task.task} — ${task.title}` : task.task
  const blockers = task.blockedBy?.length ? "blockers are completed" : "nothing blocks this"
  return { task: task.task, title: task.title || task.task, status: task.status, summary: readySummary(name, task.status, blockers) }
}

function readySummary(name: string, status: TaskStatus, blockers: string) {
  switch (status) {
    case "queued":
      return `${name} (queued) — ${blockers}. Start this.`
    case "blocked":
      return `${name} (blocked) — the worker reported blocked. Continue this.`
    case "running":
      return `${name} (running) — the latest run was submitted. Continue this.`
    case "in-review":
      return `${name} (in-review) — continue the review. Do not implement it again.`
    case "needs-decision":
      return `${name} (needs-decision) — resolve the decision before implementing.`
    case "done":
      return `${name} (done) — already done. Do not repeat.`
    default: {
      const never: never = status
      return never
    }
  }
}

function advise(sessions: SessionContinuation[]) {
  const ranked: Ranked[] = []
  sessions.forEach((session, sessionIndex) => {
    for (const attempt of session.interrupted) {
      const action: ContinuationAction = attempt.resumeClose ? "resume-close" : "continue"
      ranked.push({ task: attempt.task, action, rank: rank(action, false), session: sessionIndex })
    }
    for (const work of session.ready) {
      const action = readyAction(work.status)
      if (!action) continue
      ranked.push({ task: work.task, action, rank: rank(action, true), session: sessionIndex })
    }
  })
  ranked.sort((a, b) => a.rank - b.rank || a.session - b.session || a.task.localeCompare(b.task))
  const continueWith = ranked.map(({ task, action }) => ({ task, action }))
  const continuing = new Set(continueWith.map((step) => step.task))
  const bare: string[] = []
  const phrases: string[] = []
  for (const session of sessions) {
    for (const attempt of session.completed) {
      const phrase = continuing.has(attempt.task) ? `the completed attempt of ${attempt.task}` : attempt.task
      pushPhrase(continuing.has(attempt.task) ? phrases : bare, phrase)
    }
    for (const attempt of session.closed) pushPhrase(phrases, `the ${attempt.state} attempt of ${attempt.task}`)
  }
  const doNotRepeat = [...bare, ...phrases]
  return { continueWith, doNotRepeat, recommendation: lead(sessions, continueWith, doNotRepeat) }
}

function pushPhrase(target: string[], phrase: string) {
  if (!target.includes(phrase)) target.push(phrase)
}

function readyAction(status: TaskStatus): ContinuationAction | undefined {
  switch (status) {
    case "done":
      return
    case "queued":
      return "start"
    case "blocked":
    case "running":
      return "continue"
    case "in-review":
      return "review"
    case "needs-decision":
      return "decide"
    default: {
      const never: never = status
      return never
    }
  }
}

function rank(action: ContinuationAction, fromReady: boolean) {
  switch (action) {
    case "resume-close":
      return 0
    case "continue":
      return fromReady ? 2 : 1
    case "start":
      return 3
    case "review":
      return 4
    case "decide":
      return 5
    default: {
      const never: never = action
      return never
    }
  }
}

function lead(sessions: SessionContinuation[], steps: ContinuationStep[], repeats: string[]) {
  const bits = [steps.length ? sentence(clauses(steps)) : "Nothing to continue."]
  if (!steps.length && !sessions.length) bits.push("No open session brief.")
  if (repeats.length) bits.push(`Do not repeat ${join(repeats, "or")}.`)
  bits.push("Nothing was changed.")
  return bits.join(" ")
}

function clauses(steps: ContinuationStep[]) {
  const groups: ContinuationStep[][] = []
  for (const step of steps) {
    const last = groups.at(-1)
    if (!last || last[0].action !== step.action) groups.push([step])
    else last.push(step)
  }
  return groups.map((group, index) => clause(group[0].action, group.map((step) => step.task), index === 0))
}

function clause(action: ContinuationAction, tasks: string[], first: boolean) {
  const names = join(tasks, "and")
  switch (action) {
    case "resume-close":
      return `${first ? "resume" : "and resume"} the close for ${names}`
    case "continue":
      return `${first ? "continue" : "then continue"} ${names}`
    case "start":
      return `${first ? "start" : "then start"} ${names}`
    case "review":
      return `${first ? "continue" : "then continue"} the review on ${names}`
    case "decide":
      return `${first ? "resolve" : "and resolve"} the decision on ${names}`
    default: {
      const never: never = action
      return never
    }
  }
}

function sentence(parts: string[]) {
  const [first, ...rest] = parts
  const head = first.charAt(0).toUpperCase() + first.slice(1)
  return `${[head, ...rest].join(", ")}.`
}

function join(items: string[], conjunction: "and" | "or") {
  if (items.length <= 1) return items[0] ?? ""
  if (items.length === 2) return `${items[0]} ${conjunction} ${items[1]}`
  return `${items.slice(0, -1).join(", ")}, ${conjunction} ${items.at(-1)}`
}
