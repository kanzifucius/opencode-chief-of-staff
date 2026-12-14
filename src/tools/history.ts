import { workflowEvents, type WorkflowEvent } from "../store/events.ts"
import { taskGeneration, terminalStates, type TerminalState, type TerminalTask } from "../store/history.ts"
import { listOptional } from "../store/optional.ts"
import { isTaskId, type Store } from "../store/paths.ts"
import type { Run } from "../store/runs.ts"
import { loadTask } from "../store/tasks.ts"
import type { TaskFile } from "../store/task-types.ts"

export const HISTORY_LIMIT = 20
export const HISTORY_USAGE =
  "Usage: /chief-history <task-id> [limit <number>|all] [kind lifecycle|routing|review] [attempt <number>] [since <time>]"

const HISTORY_KEYS = ["limit", "kind", "attempt", "since"] as const
type HistoryKey = (typeof HISTORY_KEYS)[number]
type EventKind = WorkflowEvent["kind"]
type AttemptMode = "archived" | "active" | "active-archived"

export type HistoryQuery = {
  task: string
  limit: number | "all"
  kind?: EventKind
  attempt?: number
  since?: string
}

type Archive = { key: string; record: TerminalTask }
type Attempt = {
  number: number
  mode: AttemptMode
  task?: TaskFile
  archive?: Archive
  events: WorkflowEvent[]
}
type View = Attempt & { shown: WorkflowEvent[]; omitted: number }

export function parseHistoryArgs(text: string): { ok: true; query: HistoryQuery } | { ok: false; error: string } {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length || !isTaskId(tokens[0])) return fail(HISTORY_USAGE)
  const query: HistoryQuery = { task: tokens[0], limit: HISTORY_LIMIT }
  const seen = new Set<HistoryKey>()
  for (let i = 1; i < tokens.length; i++) {
    const raw = tokens[i]
    const key = raw.replace(/^--/, "")
    if (!isHistoryKey(key)) return fail(`Unrecognised history option "${raw}".`)
    if (seen.has(key)) return fail(`${key} was given twice.`)
    seen.add(key)
    const value = tokens[++i]
    if (value === undefined) return fail(`${key} needs a value.`)
    const problem = applyOption(query, key, value)
    if (problem) return fail(problem)
  }
  return { ok: true, query }
}

export async function taskHistory(store: Store, text: string) {
  const parsed = parseHistoryArgs(text)
  if (!parsed.ok) return parsed.error
  const { query } = parsed
  const active = await loadTask(store, query.task)
  const archives = await archivesFor(store, query.task)
  if (!active && !archives.length) return `No active or archived task for ${query.task}. Check the task id.`
  const live = active ? await taskGeneration(store, query.task) : undefined
  const built = buildAttempts(active, archives, live?.key)
  assignHistoryEvents(built, await workflowEvents(store, query.task))
  if (query.attempt !== undefined && (query.attempt < 1 || query.attempt > built.length))
    return `No attempt ${query.attempt} for ${query.task}. This task has ${built.length} attempt${built.length === 1 ? "" : "s"}.`
  const selected = selectAttempts(built, query)
  const limited = limitEvents(selected, query.limit)
  const folded = foldEmptied(limited)
  const capped = capSections(folded.shown, query.limit)
  const views = capped.shown
  const runs = await runIndex(store, views.flatMap((view) => view.shown))
  const matched = selected.reduce((sum, attempt) => sum + attempt.events.length, 0)
  return render(query, built, views, matched, folded.omitted + capped.omitted, runs)
}

function fail(message: string) {
  return { ok: false as const, error: message === HISTORY_USAGE ? HISTORY_USAGE : `${message}\n${HISTORY_USAGE}` }
}

function isHistoryKey(value: string): value is HistoryKey {
  return (HISTORY_KEYS as readonly string[]).includes(value)
}

function applyOption(query: HistoryQuery, key: HistoryKey, value: string) {
  switch (key) {
    case "limit":
      return applyLimit(query, value)
    case "kind":
      return applyKind(query, value)
    case "attempt":
      return applyAttempt(query, value)
    case "since":
      return applySince(query, value)
    default: {
      const never: never = key
      return never
    }
  }
}

function applyLimit(query: HistoryQuery, value: string) {
  if (value === "all") {
    query.limit = "all"
    return
  }
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    return "limit must be a positive whole number or all."
  query.limit = Number(value)
}

function applyKind(query: HistoryQuery, value: string) {
  if (value !== "lifecycle" && value !== "routing" && value !== "review")
    return "kind must be lifecycle, routing, or review."
  query.kind = value
}

function applyAttempt(query: HistoryQuery, value: string) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    return "attempt must be a positive whole number."
  query.attempt = Number(value)
}

function applySince(query: HistoryQuery, value: string) {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value))
    return "since must be a date or time, such as 2026-01-01 or 2026-01-01T00:00:00.000Z."
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return "since must be a date or time, such as 2026-01-01 or 2026-01-01T00:00:00.000Z."
  query.since = new Date(parsed).toISOString()
}

async function archivesFor(store: Store, task: string) {
  const names = await listOptional(store.file("history"))
  const archives: Archive[] = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    const record = await store.load<TerminalTask>("history", name.slice(0, -5))
    if (!record || record.task !== task || !isTerminal(record.terminal) || typeof record.closedAt !== "string" || typeof record.revision !== "string") continue
    archives.push({ key: name.slice(0, -5), record })
  }
  return archives.sort((a, b) => a.record.closedAt.localeCompare(b.record.closedAt) || a.key.localeCompare(b.key))
}

function isTerminal(value: string): value is TerminalState {
  return (terminalStates as readonly string[]).includes(value)
}

function buildAttempts(active: TaskFile | undefined, archives: Archive[], liveKey?: string) {
  const attempts: Attempt[] = archives.map((archive) => ({
    number: 0,
    mode: liveKey !== undefined && archive.key === liveKey ? "active-archived" : "archived",
    task: liveKey !== undefined && archive.key === liveKey ? active : undefined,
    archive,
    events: [],
  }))
  if (active && !attempts.some((attempt) => attempt.mode === "active-archived"))
    attempts.push({ number: 0, mode: "active", task: active, events: [] })
  attempts.forEach((attempt, index) => {
    attempt.number = index + 1
  })
  return attempts
}

function selectAttempts(attempts: Attempt[], query: HistoryQuery) {
  const chosen = query.attempt === undefined ? attempts : attempts.filter((attempt) => attempt.number === query.attempt)
  return chosen
    .map((attempt) => ({ ...attempt, events: attempt.events.filter((event) => keepEvent(event, query)) }))
    .filter((attempt) => keepAttempt(attempt, query))
}

function keepEvent(event: WorkflowEvent, query: HistoryQuery) {
  if (query.kind && event.kind !== query.kind) return false
  if (query.since && event.timestamp < query.since) return false
  return true
}

function keepAttempt(attempt: Attempt, query: HistoryQuery) {
  if (query.attempt !== undefined) return true
  if (query.kind && !attempt.events.length) return false
  if (!query.since) return true
  if (attempt.events.length) return true
  const closed = attempt.archive?.record.closedAt
  const updated = attempt.task?.updated
  return (closed !== undefined && closed >= query.since) || (updated !== undefined && updated >= query.since)
}

function foldEmptied(views: View[]) {
  let omitted = 0
  while (views[omitted]?.shown.length === 0 && views[omitted].omitted > 0) omitted++
  return { shown: views.slice(omitted), omitted }
}

function capSections(views: View[], limit: number | "all") {
  if (limit === "all" || views.length <= limit) return { shown: views, omitted: 0 }
  return { shown: views.slice(views.length - limit), omitted: views.length - limit }
}

function limitEvents(attempts: Attempt[], limit: number | "all"): View[] {
  if (limit === "all") return attempts.map((attempt) => ({ ...attempt, shown: attempt.events, omitted: 0 }))
  let budget = limit
  const views = [...attempts].reverse().map((attempt) => {
    const take = Math.min(budget, attempt.events.length)
    budget -= take
    return { ...attempt, shown: attempt.events.slice(attempt.events.length - take), omitted: attempt.events.length - take }
  })
  return views.reverse()
}

async function runIndex(store: Store, events: WorkflowEvent[]) {
  const ids = [...new Set(events.flatMap((event) => event.runId ? [event.runId] : []))]
  const entries = await Promise.all(ids.map(async (id) => [id, await store.load<Run>("runs", id)] as const))
  return new Map(entries)
}

function render(query: HistoryQuery, all: Attempt[], views: View[], matched: number, omittedAttempts: number, runs: Map<string, Run | undefined>) {
  const shown = views.reduce((sum, view) => sum + view.shown.length, 0)
  const lines = [summary(query, all, matched, shown, omittedAttempts)]
  if (!views.length) return lines.join("\n")
  for (const view of views) {
    lines.push("", heading(view), ...detail(view), ...eventBlock(view, runs, Boolean(query.since)))
  }
  return lines.join("\n")
}

function summary(query: HistoryQuery, all: Attempt[], matched: number, shown: number, omittedAttempts: number) {
  const archived = all.filter((attempt) => attempt.mode === "archived").length
  const active = all.length - archived
  const mix = [
    archived ? `${archived} archived` : undefined,
    active ? `${active} active` : undefined,
  ].filter((item): item is string => item !== undefined)
  const bits = [`${query.task}: ${all.length} attempt${all.length === 1 ? "" : "s"} (${mix.join(", ")}).`]
  if (query.kind && matched === 0) bits.push(`No ${query.kind} events.`)
  else if (query.since && matched === 0 && !shown) bits.push(`No events since ${query.since}.`)
  else if (shown < matched) bits.push(`Showing the latest ${shown} of ${matched}${kindWord(query)} event${matched === 1 ? "" : "s"}${sinceWord(query)}.`)
  else if (query.kind || query.since) bits.push(`Showing ${shown}${kindWord(query)} event${shown === 1 ? "" : "s"}${sinceWord(query)}.`)
  if (omittedAttempts) bits.push(`${omittedAttempts} earlier attempt${omittedAttempts === 1 ? "" : "s"} omitted.`)
  return bits.join(" ")
}

function kindWord(query: HistoryQuery) {
  return query.kind ? ` ${query.kind}` : ""
}

function sinceWord(query: HistoryQuery) {
  return query.since ? ` since ${query.since}` : ""
}

function heading(view: View) {
  const title = view.task?.title || view.archive?.record.title
  const name = title && title !== view.task?.task && title !== view.archive?.record.task ? ` — ${title}` : ""
  return `Attempt ${view.number}${name} — ${headingState(view)}`
}

function headingState(view: View) {
  switch (view.mode) {
    case "archived":
      return `archived as ${view.archive?.record.terminal} at ${view.archive?.record.closedAt}`
    case "active":
      return `active (${view.task?.status}, updated ${view.task?.updated})`
    case "active-archived":
      return `active (${view.task?.status}, updated ${view.task?.updated}); archive recorded as ${view.archive?.record.terminal} at ${view.archive?.record.closedAt}`
    default: {
      const never: never = view.mode
      return never
    }
  }
}

function detail(view: View) {
  const record = view.archive?.record
  if (!record) return []
  const lines = [`  revision ${record.revision.slice(0, 12)}`]
  if (record.outcome) lines.push(`  outcome: ${record.outcome}`)
  return lines
}

function eventBlock(view: View, runs: Map<string, Run | undefined>, since: boolean) {
  if (!view.shown.length && !view.omitted) return [since ? "  No workflow events in this window." : "  No workflow events."]
  const lines: string[] = []
  if (view.omitted) lines.push(`  Earlier events omitted (${view.omitted}).`)
  const seen = new Set<string>()
  for (const event of view.shown) {
    if (event.runId && !seen.has(event.runId)) {
      seen.add(event.runId)
      lines.push(runHeading(event.runId, runs.get(event.runId)))
    }
    lines.push(eventLine(event), ...event.reasons.filter(Boolean).map((reason) => `    ${reason.replace(/\s+/g, " ").trim()}`))
  }
  return lines
}

function runHeading(id: string, run: Run | undefined) {
  const bits = [id, run?.label, run?.agent].filter((bit): bit is string => Boolean(bit))
  return `  Run ${bits.join(" · ")}${run?.routedAt ? ` · routed ${run.routedAt}` : ""}`
}

function eventLine(event: WorkflowEvent) {
  return `  ${event.timestamp}  ${event.kind}  ${event.action}  ${event.actor}${event.runId ? `  run ${event.runId}` : ""}`
}

// Close records its timestamp, then the event is appended, so that line can sit just after
// closedAt and still belongs to the attempt it closed.
function assignHistoryEvents(attempts: Attempt[], events: WorkflowEvent[]) {
  const fenced = attempts.filter((attempt) => attempt.archive)
  let start = 0
  for (let i = 0; i < fenced.length; i++) {
    const current = fenced[i].archive
    if (!current) continue
    const archive = current.record
    const nextClosed = fenced[i + 1]?.archive?.record.closedAt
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
