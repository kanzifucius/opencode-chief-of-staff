import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { DONE_WHEN_ACCEPTED_FORMAT, doneWhenRunnable, stripDoneWhenPrefix } from "../policy/doc.ts"
import { openTask } from "../application/open.ts"
import { findSessionDoc, saveSessionDoc, withDocLock, type DocRest, type SessionDoc, type TicketDraft, type TicketList } from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { dependencyIndex, listTasks, type TaskFile } from "../store/tasks.ts"
import { specRefusal } from "./spec.ts"

// Proposed tickets live on the session under ## Tickets, one "### NN-slug" block each:
// What to build, Blocked by, Acceptance criteria, Done when and Status. ticket_draft writes the list.
// ticket_approve marks it accepted and opens every ticket as a task with its blockers wired.

export type { TicketDraft, TicketList }

type TicketContext = {
  sessionID?: string
  progress?: (update: { title: string }) => Promise<void>
}

function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim()
}

type Blocker = Pick<TaskFile, "task" | "title" | "sessionKey">

async function eligibleBlockers(store: Store, doc: SessionDoc, files: TaskFile[]) {
  const deps = await dependencyIndex(store, files)
  return [...deps.entries].filter(task => boundToDoc(task, doc) &&
    (task.state === "pending" || task.state === "completed"))
}

function boundToDoc(task: Blocker, doc: SessionDoc) {
  if (!task.sessionKey) return false
  return (
    task.sessionKey === doc.session ||
    task.sessionKey === doc.slug ||
    doc.sessions.includes(task.sessionKey)
  )
}

function ticketSlug(title: string) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "")
  return slug || "ticket"
}

function ticketId(index: number, title: string) {
  return `${String(index + 1).padStart(2, "0")}-${ticketSlug(title)}`
}

type RawTicket = { title: string; whatToBuild: string; blockedBy: string[]; ac: string; doneWhen: string }

function readBlockedBy(raw: unknown, title: string): string[] {
  if (raw === undefined || raw === null || raw === "") return []
  if (!Array.isArray(raw)) throw new Error(`ticket_draft blockedBy for "${title}" must be a list of ticket ids, ticket titles or task ids.`)
  const ids: string[] = []
  for (const item of raw) {
    const id = oneLine(String(item))
    if (!id || /^none$/i.test(id)) continue
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

function readTickets(raw: unknown): RawTicket[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("ticket_draft needs a tickets list. Each ticket has a title, what to build, acceptance criteria, a runnable done-when and the tickets that block it.")
  }
  const tickets: RawTicket[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("ticket_draft tickets must be objects with title, whatToBuild, ac and doneWhen.")
    }
    const row = item as { title?: unknown; whatToBuild?: unknown; blockedBy?: unknown; ac?: unknown; doneWhen?: unknown }
    const title = oneLine(String(row.title ?? ""))
    const whatToBuild = oneLine(String(row.whatToBuild ?? ""))
    const ac = oneLine(String(row.ac ?? ""))
    const doneWhen = stripDoneWhenPrefix(oneLine(String(row.doneWhen ?? "")))
    if (!title) throw new Error("ticket_draft needs a title on every ticket.")
    if (!whatToBuild) throw new Error(`ticket_draft needs what to build for "${title}".`)
    if (!ac) throw new Error(`ticket_draft needs acceptance criteria (ac) for "${title}", for example: WHEN … the system SHALL …`)
    if (!doneWhen || !doneWhenRunnable(doneWhen)) {
      throw new Error(`ticket_draft doneWhen for "${title}" is not runnable. Use the accepted form: ${DONE_WHEN_ACCEPTED_FORMAT}`)
    }
    if (seen.has(title)) throw new Error(`ticket_draft lists "${title}" twice.`)
    seen.add(title)
    tickets.push({ title, whatToBuild, ac, doneWhen, blockedBy: readBlockedBy(row.blockedBy, title) })
  }
  return tickets
}

function draftCycle(tickets: TicketDraft[]) {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket.blockedBy]))
  const visiting = new Set<string>()
  const seen = new Set<string>()
  const walk = (id: string): boolean => {
    if (visiting.has(id)) return true
    if (seen.has(id)) return false
    visiting.add(id)
    for (const blocker of byId.get(id) ?? []) {
      if (byId.has(blocker) && walk(blocker)) return true
    }
    visiting.delete(id)
    seen.add(id)
    return false
  }
  return tickets.some((ticket) => walk(ticket.id))
}

async function requireDoc(store: Store, sessionID: string, tool: string, cfg?: Pick<Config, "grill">) {
  const doc = await findSessionDoc(store, sessionID)
  if (!doc) {
    throw new Error(`No session for ${sessionID}. Call session_start first, then ${tool}.`)
  }
  if (doc.status === "closed") {
    throw new Error(`Session ${doc.session} is closed. Reopen it before ${tool}.`)
  }
  if (cfg?.grill && doc.grill !== "confirmed" && doc.grill !== "skipped") {
    throw new Error(
      `Session ${doc.session} is not grilled. Call session_decide with grill confirmed or skipped before ${tool}.`,
    )
  }
  return doc
}

function sessionOf(input: { session?: unknown }, context?: TicketContext) {
  const fromInput = input.session !== undefined ? String(input.session).trim() : ""
  const fromContext = context?.sessionID?.trim() ?? ""
  return fromInput || fromContext
}

export function writeTicketDraft(store: Store, sessionID: string, ...rest: DocRest<typeof writeTicketDraftLocked>) {
  return withDocLock(store, sessionID, () => writeTicketDraftLocked(store, sessionID, ...rest))
}

async function writeTicketDraftLocked(
  store: Store,
  sessionID: string,
  rawTickets: unknown,
  cfg?: Pick<Config, "grill">,
) {
  const doc = await requireDoc(store, sessionID, "ticket_draft", cfg)
  const raw = readTickets(rawTickets)
  const before = doc.tickets?.tickets ?? []
  const tickets: TicketDraft[] = raw.map((ticket, index) => ({
    id: ticketId(index, ticket.title),
    ...ticket,
    // A re-draft keeps the task of a ticket that is already open under the same title.
    task: before.find((old) => old.title === ticket.title)?.task ?? "",
  }))
  const open = await eligibleBlockers(store, doc, await listTasks(store))
  const openIds = new Set(open.map((task) => task.task))
  const ticketRef = new Map<string, string>()
  for (const ticket of tickets) {
    ticketRef.set(ticket.id, ticket.id)
    ticketRef.set(ticket.title, ticket.id)
  }
  for (const ticket of tickets) {
    ticket.blockedBy = ticket.blockedBy.map((blocker) => {
      const own = ticketRef.get(blocker)
      if (own === ticket.id) throw new Error(`ticket_draft "${ticket.title}" cannot block itself.`)
      if (own) return own
      const byTitle = open.filter((task) => task.title === blocker)
      if (byTitle.length === 1) return byTitle[0].task
      if (openIds.has(blocker)) return blocker
      throw new Error(
        `ticket_draft "${ticket.title}" is blocked by "${blocker}", which is not another ticket in this draft and is not an open task on this session.`,
      )
    })
  }
  if (draftCycle(tickets)) {
    throw new Error("ticket_draft blockedBy would cycle. Remove the cycle before the quiz.")
  }
  const list = { approved: false, tickets }
  await saveSessionDoc(store, { ...doc, tickets: list })
  return { session: doc.session, tickets: tickets.length }
}

type ApproveConfig = Pick<Config, "grill" | "spec">

// Phase one marks the list approved under the session lock. Phase two opens each ticket as a task in
// blocker order, outside the lock because task_open locks the session too, and writes the task id back.
// Re-running skips tickets that already have a task, so a failed open can be retried.
export async function approveTicketDraft(store: Store, sessionID: string, cfg?: ApproveConfig) {
  const doc = await withDocLock(store, sessionID, async () => {
    const found = await requireDoc(store, sessionID, "ticket_approve", cfg)
    const list = found.tickets ?? { approved: false, tickets: [] }
    if (list.tickets.length === 0) {
      throw new Error(`Session ${found.session} has no ticket draft. Call ticket_draft before ticket_approve.`)
    }
    if (cfg?.spec) {
      const refusal = await specRefusal(store, found)
      if (refusal) throw new Error(refusal)
    }
    await saveSessionDoc(store, { ...found, tickets: { approved: true, tickets: list.tickets } })
    return found
  })
  const list = (await findSessionDoc(store, doc.session))?.tickets ?? { approved: true, tickets: [] }
  const taskOf = new Map(list.tickets.filter((ticket) => ticket.task).map((ticket) => [ticket.id, ticket.task]))
  const opened: string[] = []
  const pending = list.tickets.filter((ticket) => !ticket.task)
  while (pending.length) {
    const index = pending.findIndex((ticket) =>
      ticket.blockedBy.every((blocker) => taskOf.has(blocker) || !list.tickets.some((other) => other.id === blocker)))
    if (index < 0) throw new Error(`ticket_approve found a blocker cycle in session ${doc.session}. Redraft the tickets.`)
    const [ticket] = pending.splice(index, 1)
    const result = await openTask(store, {
      title: ticket.title,
      session: doc.session,
      doneWhen: ticket.doneWhen,
      ac: ticket.ac,
      blockedBy: ticket.blockedBy.map((blocker) => taskOf.get(blocker) ?? blocker),
    }, { grill: Boolean(cfg?.grill) })
    taskOf.set(ticket.id, result.task)
    opened.push(result.task)
    await withDocLock(store, doc.session, async () => {
      const fresh = await findSessionDoc(store, doc.session)
      if (!fresh) return
      const current = fresh.tickets ?? { approved: true, tickets: [] }
      await saveSessionDoc(store, {
        ...fresh,
        tickets: {
          approved: current.approved,
          tickets: current.tickets.map((item) => (item.id === ticket.id ? { ...item, task: result.task } : item)),
        },
      })
    })
  }
  return { session: doc.session, tickets: list.tickets.length, opened }
}

export function formatTicketDraft(result: { session: string; tickets: number }) {
  return `Drafted ${result.tickets} ticket${result.tickets === 1 ? "" : "s"} on session ${result.session}. No task was opened. Quiz the granularity and the edges, then call ticket_approve after the user accepts the list.`
}

export function formatTicketApprove(result: { session: string; tickets: number; opened: string[] }) {
  const opened = result.opened.length ? ` Opened ${result.opened.join(", ")}.` : " Every ticket already had a task."
  return `Approved ${result.tickets} ticket${result.tickets === 1 ? "" : "s"} on session ${result.session}.${opened} A task waits for its blockers to be done before it starts. Use these ids for the worktree and every later tool.`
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
              whatToBuild: { type: "string", description: renderTemplate("tools/tickets-what.md") },
              ac: { type: "string", description: renderTemplate("tools/tickets-ac.md") },
              doneWhen: { type: "string", description: renderTemplate("tools/tickets-done-when.md", { doneWhen: DONE_WHEN_ACCEPTED_FORMAT }) },
              blockedBy: {
                type: "array",
                items: { type: "string" },
                description: renderTemplate("tools/tickets-blocked.md"),
              },
            },
            required: ["title", "whatToBuild", "ac", "doneWhen"],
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
      return { content: formatTicketDraft(result) + renderTemplate("stages/tickets.md") }
    },
  }
}

export function ticketApproveTool(store: Store, cfg?: ApproveConfig) {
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