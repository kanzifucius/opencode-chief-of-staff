import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { findSessionBrief, replaceBriefBody, saveSessionBrief, withBriefLock, type BriefRest, type SessionBrief } from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { dependencyIndex, listTasks, type TaskFile } from "../store/tasks.ts"

// Proposed tickets live on the session brief, outside the generated checklist.
// ticket_draft writes the list. ticket_approve marks it accepted. Neither tool opens a task.

export type TicketDraft = {
  title: string
  delivers: string
  blockedBy: string[]
}

export type TicketList = {
  approved: boolean
  tickets: TicketDraft[]
}

type TicketContext = {
  sessionID?: string
  progress?: (update: { title: string }) => Promise<void>
}

const TICKETS_HEADING = /^##\s+Tickets\s*$/im

function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim()
}

type Blocker = Pick<TaskFile, "task" | "title" | "briefSession">

async function eligibleBlockers(store: Store, brief: SessionBrief, files: TaskFile[]) {
  const deps = await dependencyIndex(store, files)
  return [...deps.entries].filter(task => boundToBrief(task, brief) &&
    (task.state === "pending" || task.state === "completed"))
}

function boundToBrief(task: Blocker, brief: SessionBrief) {
  if (!task.briefSession) return false
  return (
    task.briefSession === brief.session ||
    task.briefSession === brief.slug ||
    brief.sessions.includes(task.briefSession)
  )
}

export function ticketsSection(body: string) {
  const start = TICKETS_HEADING.exec(body)
  if (!start || start.index === undefined) return ""
  const after = body.slice(start.index + start[0].length)
  const next = /^##\s+/m.exec(after)
  return next ? after.slice(0, next.index) : after
}

export function parseTicketList(body: string): TicketList {
  const section = ticketsSection(body)
  const approved = /^Approved:[ \t]*yes[ \t]*$/im.test(section)
  const tickets: TicketDraft[] = []
  let current: TicketDraft | undefined
  for (const raw of section.split("\n")) {
    const line = raw.replace(/\s+$/, "")
    const title = /^-\s+title:\s*(.*)$/i.exec(line)
    if (title) {
      current = { title: title[1].trim(), delivers: "", blockedBy: [] }
      tickets.push(current)
      continue
    }
    if (!current) continue
    const delivers = /^\s+delivers:\s*(.*)$/i.exec(line)
    if (delivers) {
      current.delivers = delivers[1].trim()
      continue
    }
    const blocked = /^\s+blocked by:\s*(.*)$/i.exec(line)
    if (!blocked) continue
    const value = blocked[1].trim()
    current.blockedBy =
      !value || /^none$/i.test(value)
        ? []
        : value
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
  }
  return { approved, tickets: tickets.filter((ticket) => ticket.title) }
}

export function renderTicketList(list: TicketList) {
  const lines = ["## Tickets", `Approved: ${list.approved ? "yes" : "no"}`]
  for (const ticket of list.tickets) {
    lines.push(`- title: ${ticket.title}`)
    lines.push(`  delivers: ${ticket.delivers}`)
    lines.push(`  blocked by: ${ticket.blockedBy.length ? ticket.blockedBy.join(", ") : "none"}`)
  }
  return `${lines.join("\n")}\n`
}

export function applyTicketList(body: string, list: TicketList) {
  const block = renderTicketList(list)
  const start = TICKETS_HEADING.exec(body)
  if (start && start.index !== undefined) {
    const afterStart = start.index + start[0].length
    const after = body.slice(afterStart)
    const next = /^##\s+/m.exec(after)
    const rest = next ? after.slice(next.index) : ""
    return `${body.slice(0, start.index).trimEnd()}\n\n${block}\n${rest}`.replace(/\n{3,}/g, "\n\n")
  }
  const tasks = /^##\s+Tasks\s*$/im.exec(body)
  if (tasks && tasks.index !== undefined) {
    return `${body.slice(0, tasks.index).trimEnd()}\n\n${block}\n${body.slice(tasks.index)}`
  }
  const trimmed = body.trimEnd()
  return `${trimmed}${trimmed ? "\n\n" : ""}${block}`
}

function readBlockedBy(raw: unknown, title: string): string[] {
  if (raw === undefined || raw === null || raw === "") return []
  if (!Array.isArray(raw)) throw new Error(`ticket_draft blockedBy for "${title}" must be a list of ticket titles or task ids.`)
  const ids: string[] = []
  for (const item of raw) {
    const id = oneLine(String(item))
    if (!id || /^none$/i.test(id)) continue
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

function readTickets(raw: unknown): TicketDraft[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("ticket_draft needs a tickets list. Each ticket has a title, what it delivers, and the tickets that block it.")
  }
  const tickets: TicketDraft[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("ticket_draft tickets must be objects with title and delivers.")
    }
    const row = item as { title?: unknown; delivers?: unknown; blockedBy?: unknown }
    const title = oneLine(String(row.title ?? ""))
    const delivers = oneLine(String(row.delivers ?? ""))
    if (!title) throw new Error("ticket_draft needs a title on every ticket.")
    if (!delivers) throw new Error(`ticket_draft needs what "${title}" delivers.`)
    if (seen.has(title)) throw new Error(`ticket_draft lists "${title}" twice.`)
    seen.add(title)
    tickets.push({ title, delivers, blockedBy: readBlockedBy(row.blockedBy, title) })
  }
  return tickets
}

function draftCycle(tickets: TicketDraft[]) {
  const byTitle = new Map(tickets.map((ticket) => [ticket.title, ticket.blockedBy]))
  const visiting = new Set<string>()
  const seen = new Set<string>()
  const walk = (title: string): boolean => {
    if (visiting.has(title)) return true
    if (seen.has(title)) return false
    visiting.add(title)
    for (const blocker of byTitle.get(title) ?? []) {
      if (byTitle.has(blocker) && walk(blocker)) return true
    }
    visiting.delete(title)
    seen.add(title)
    return false
  }
  return tickets.some((ticket) => walk(ticket.title))
}

async function requireBrief(store: Store, sessionID: string, tool: string, cfg?: Pick<Config, "grill">) {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) {
    throw new Error(`No session brief for ${sessionID}. Call brief_ensure (or brief_resume) first, then ${tool}.`)
  }
  if (brief.status === "closed") {
    throw new Error(`Session brief ${brief.session} is closed. Reopen it before ${tool}.`)
  }
  if (cfg?.grill && brief.grill !== "confirmed" && brief.grill !== "skipped") {
    throw new Error(
      `Session brief ${brief.session} is not grilled. Call brief_grill with confirmed or skipped before ${tool}.`,
    )
  }
  return brief
}

function sessionOf(input: { session?: unknown }, context?: TicketContext) {
  const fromInput = input.session !== undefined ? String(input.session).trim() : ""
  const fromContext = context?.sessionID?.trim() ?? ""
  return fromInput || fromContext
}

export function writeTicketDraft(store: Store, sessionID: string, ...rest: BriefRest<typeof writeTicketDraftLocked>) {
  return withBriefLock(store, sessionID, () => writeTicketDraftLocked(store, sessionID, ...rest))
}

async function writeTicketDraftLocked(
  store: Store,
  sessionID: string,
  rawTickets: unknown,
  cfg?: Pick<Config, "grill">,
) {
  const brief = await requireBrief(store, sessionID, "ticket_draft", cfg)
  const tickets = readTickets(rawTickets)
  const titles = new Set(tickets.map((ticket) => ticket.title))
  const open = await eligibleBlockers(store, brief, await listTasks(store))
  const openIds = new Set(open.map((task) => task.task))
  const openTitles = new Set(open.map((task) => task.title))
  for (const ticket of tickets) {
    for (const blocker of ticket.blockedBy) {
      if (blocker === ticket.title) {
        throw new Error(`ticket_draft "${ticket.title}" cannot block itself.`)
      }
      if (titles.has(blocker) || openIds.has(blocker) || openTitles.has(blocker)) continue
      throw new Error(
        `ticket_draft "${ticket.title}" is blocked by "${blocker}", which is not another ticket in this draft and is not an open task on this brief.`,
      )
    }
  }
  if (draftCycle(tickets)) {
    throw new Error("ticket_draft blockedBy would cycle. Remove the cycle before the quiz.")
  }
  const list = { approved: false, tickets }
  const body = applyTicketList(brief.body, list)
  await replaceBriefBody(store, brief.session, body)
  await saveSessionBrief(store, { ...brief, body })
  return { session: brief.session, tickets: tickets.length }
}

export function approveTicketDraft(store: Store, sessionID: string, ...rest: BriefRest<typeof approveTicketDraftLocked>) {
  return withBriefLock(store, sessionID, () => approveTicketDraftLocked(store, sessionID, ...rest))
}

async function approveTicketDraftLocked(store: Store, sessionID: string, cfg?: Pick<Config, "grill">) {
  const brief = await requireBrief(store, sessionID, "ticket_approve", cfg)
  const list = parseTicketList(brief.body)
  if (list.tickets.length === 0) {
    throw new Error(`Session brief ${brief.session} has no ticket draft. Call ticket_draft before ticket_approve.`)
  }
  const approved = { approved: true, tickets: list.tickets }
  const body = applyTicketList(brief.body, approved)
  await replaceBriefBody(store, brief.session, body)
  await saveSessionBrief(store, { ...brief, body })
  return { session: brief.session, tickets: list.tickets.length }
}

function sameIds(left: string[], right: string[]) {
  if (left.length !== right.length) return false
  const a = [...left].sort()
  const b = [...right].sort()
  return a.every((id, index) => id === b[index])
}

function resolveBlocker(blocker: string, tasks: Blocker[]) {
  const byId = tasks.find((task) => task.task === blocker)
  if (byId) return byId.task
  const matches = tasks.filter((task) => task.title === blocker)
  if (matches.length > 1) {
    throw new Error(`Approved ticket blocker "${blocker}" matches more than one task on this brief. Name the task id.`)
  }
  return matches[0]?.task
}

// A multi-task open must match the last approved draft. One-task sessions skip this gate.
export async function ticketGateRefusal(
  store: Store,
  brief: SessionBrief,
  title: string,
  blockedBy: string[] | undefined,
): Promise<string | undefined> {
  const files = await listTasks(store)
  if (!files.some(task => boundToBrief(task, brief))) return undefined
  const tasks = await eligibleBlockers(store, brief, files)
  const list = parseTicketList(brief.body)
  if (!list.approved || list.tickets.length === 0) {
    return `Session brief ${brief.session} has no approved ticket draft. Call ticket_draft, quiz the breakdown, then ticket_approve before opening another task.`
  }
  const ticket = list.tickets.find((item) => item.title === title)
  if (!ticket) {
    return `task_open title "${title}" is not in the approved ticket draft. Open a title the draft named, or draft and approve the list again.`
  }
  const expected: string[] = []
  for (const blocker of ticket.blockedBy) {
    const id = resolveBlocker(blocker, tasks)
    if (!id) {
      return `Approved ticket "${title}" is blocked by "${blocker}", which is not open on this brief yet. Open that ticket first.`
    }
    if (!expected.includes(id)) expected.push(id)
  }
  const given = blockedBy ?? []
  const extra = given.filter((id) => !expected.includes(id))
  if (extra.length) {
    return `task_open blockedBy names ${extra.join(", ")}, which the approved ticket draft did not name for "${title}".`
  }
  if (!sameIds(given, expected)) {
    const named = expected.length ? expected.join(", ") : "none"
    return `task_open blockedBy for "${title}" must match the approved ticket draft. Expected ${named}.`
  }
  return undefined
}

export function formatTicketDraft(result: { session: string; tickets: number }) {
  return `Drafted ${result.tickets} ticket${result.tickets === 1 ? "" : "s"} on session brief ${result.session}. No task was opened. Quiz the granularity and the edges, then call ticket_approve after the user accepts the list.`
}

export function formatTicketApprove(result: { session: string; tickets: number }) {
  return `Approved ${result.tickets} ticket${result.tickets === 1 ? "" : "s"} on session brief ${result.session}. Open each approved title with task_open. A blockedBy list must match that draft.`
}

export function ticketDraftTool(store: Store, cfg?: Pick<Config, "grill">) {
  return {
    name: "ticket_draft",
    description: renderTemplate("tools/tickets.md"),
    input: {
      type: "object",
      properties: {
        tickets: {
          type: "array",
          description: renderTemplate("tools/tickets-list.md"),
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: renderTemplate("tools/tickets-title.md") },
              delivers: { type: "string", description: renderTemplate("tools/tickets-delivers.md") },
              blockedBy: {
                type: "array",
                items: { type: "string" },
                description: renderTemplate("tools/tickets-blocked.md"),
              },
            },
            required: ["title", "delivers"],
            additionalProperties: false,
          },
        },
        session: {
          type: "string",
          description: renderTemplate("tools/session.md"),
        },
      },
      required: ["tickets"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: TicketContext) => {
      const input = (raw ?? {}) as { tickets?: unknown; session?: unknown }
      const sessionID = sessionOf(input, context)
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call ticket_draft from the chief session, or pass session explicitly.",
        )
      }
      const result = await writeTicketDraft(store, sessionID, input.tickets, cfg)
      return { content: formatTicketDraft(result) }
    },
  }
}

export function ticketApproveTool(store: Store, cfg?: Pick<Config, "grill">) {
  return {
    name: "ticket_approve",
    description: renderTemplate("tools/tickets-approve.md"),
    input: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: renderTemplate("tools/session.md"),
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: TicketContext) => {
      const input = (raw ?? {}) as { session?: unknown }
      const sessionID = sessionOf(input, context)
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call ticket_approve from the chief session, or pass session explicitly.",
        )
      }
      const result = await approveTicketDraft(store, sessionID, cfg)
      return { content: formatTicketApprove(result) }
    },
  }
}