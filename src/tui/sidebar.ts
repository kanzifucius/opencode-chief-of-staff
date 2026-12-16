import type { TaskRow } from "./board.ts"
import { filterRowsBySession, needsPr, statusStrip } from "./board.ts"
import type { SidebarSection } from "../config/resolve.ts"
import { SIDEBAR_SECTIONS } from "../config/resolve.ts"
import { EMPTY_TOKENS, type TaskSpend } from "../store/cost.ts"
import { KEY_FLAT_DEFAULTS, sidebarHints } from "../config/keys.ts"
import type { SessionDoc } from "../store/sessions.ts"

// Built-in route labels from routing.ts (kept local to avoid a cycle through board → sessions).
const BUILTIN_LABELS = new Set([
  "lookup",
  "map",
  "impl",
  "impl/low",
  "impl/normal",
  "impl/high",
  "review",
  "escalate",
])

export type RouteKind = "mapped" | "pass-through"

export function routeKindOf(label: string | undefined): RouteKind | undefined {
  if (!label) return undefined
  if (label.startsWith("agent/")) return "pass-through"
  if (BUILTIN_LABELS.has(label)) return undefined
  return "mapped"
}

export function statusGlyph(status: string) {
  switch (status) {
    case "done":
      return "[x]"
    case "needs-decision":
      return "[!]"
    case "blocked":
      return "[#]"
    case "running":
    case "in-review":
      return "[~]"
    default:
      return "[ ]"
  }
}

export function shortModel(model: string | undefined, mismatch = false) {
  if (!model) return undefined
  const clipped = model.length > 22 ? `${model.slice(0, 21)}…` : model
  return mismatch ? `!${clipped}` : clipped
}

/** Prefer certified actual/resolved model for sidebar display. */
export function sidebarModelOf(
  row: Pick<{ model?: string; modelActual?: string; modelResolved?: string; modelMatch?: string }, "model" | "modelActual" | "modelResolved" | "modelMatch">,
) {
  return shortModel(row.modelResolved || row.modelActual || row.model, row.modelMatch === "mismatch")
}

export function sumOpenSpend(rows: readonly Pick<TaskRow, "status" | "spend">[]): TaskSpend {
  const tokens = { ...EMPTY_TOKENS, cache: { read: 0, write: 0 } }
  let cost = 0
  for (const row of rows) {
    if (row.status === "done" || !row.spend) continue
    cost += row.spend.cost
    tokens.input += row.spend.tokens.input
    tokens.output += row.spend.tokens.output
    tokens.reasoning += row.spend.tokens.reasoning
    tokens.cache.read += row.spend.tokens.cache.read
    tokens.cache.write += row.spend.tokens.cache.write
  }
  return { cost, tokens, sessions: {} }
}

export function formatSidebarSpend(spend: TaskSpend, openCount: number) {
  const t = spend.tokens
  return `$${spend.cost.toFixed(2)}  in ${compactCount(t.input)} out ${compactCount(t.output)}  · ${openCount} open`
}

function compactCount(n: number) {
  if (n >= 1000) return `${Math.round(n / 100) / 10}k`
  return String(n)
}

// Footer / toast line: statusStrip plus optional open-task spend.
export function footerStatusLine(
  rows: readonly Pick<TaskRow, "task" | "title" | "status" | "agent" | "spend">[],
) {
  const strip = statusStrip(rows)
  const open = rows.filter((row) => row.status !== "done")
  if (open.length === 0) return strip
  const spend = sumOpenSpend(rows)
  if (!(spend.cost > 0) && spend.tokens.input + spend.tokens.output === 0) return strip
  return `${strip} · $${spend.cost.toFixed(2)}`
}

export type SidebarTaskLine = {
  id: string
  title: string
  status: string
  glyph: string
  session?: string
  blockedBy?: string[]
  ready?: boolean
}

export type SidebarAgentLine = {
  task: string
  agent: string
  model?: string
  tag?: RouteKind
  session?: string
}

export type SidebarTreeLine = {
  task: string
  worktree: string
  branch: string
  ahead: string
  pr?: string
}

export type SidebarModel = {
  kind: "missing-home" | "empty" | "child" | "chief"
  strip: string
  footer: string
  sessionID?: string
  doc?: { title: string; problem?: string; closed?: boolean }
  tasks: SidebarTaskLine[]
  agents: SidebarAgentLine[]
  trees: SidebarTreeLine[]
  spendLine?: string
  attention: { decide: string[]; findings: string[]; verifyFail: string[]; needsPr: string[] }
  child?: { task: string; status: string; model?: string; docTitle?: string }
  hints: string
}

export type BuildSidebarInput = {
  rows: readonly TaskRow[]
  sessionID?: string
  doc?: SessionDoc
  docKeys?: ReadonlySet<string>
  // True when no home / state dir could be resolved.
  missingHome?: boolean
  compact?: boolean
  sessionOnly?: boolean
  sections?: readonly SidebarSection[]
  maxLines?: number
  // Optional keybind labels for the footer hints line.
  keys?: {
    keySidebarBoard?: string
    keySidebarOpen?: string
    keySidebarJump?: string
  }
}

function sessionDocKeys(
  sessionID: string | undefined,
  doc: SessionDoc | undefined,
  docKeys: ReadonlySet<string> | undefined,
) {
  if (docKeys) return docKeys
  if (!sessionID) return undefined
  const keys = new Set<string>([sessionID])
  if (doc) {
    keys.add(doc.session)
    if (doc.slug) keys.add(doc.slug)
  }
  return keys
}

function sectionOn(sections: readonly SidebarSection[] | undefined, id: SidebarSection) {
  if (!sections || sections.length === 0) return true
  return sections.includes(id)
}

function clipGoal(goal: string | undefined) {
  if (!goal) return undefined
  const trimmed = goal.trim()
  if (!trimmed) return undefined
  return trimmed.length > 48 ? `${trimmed.slice(0, 47)}…` : trimmed
}

function shortWorktree(path: string) {
  if (path === "-") return "-"
  const parts = path.replace(/\\/g, "/").split("/")
  const last = parts[parts.length - 1] || path
  return last.length > 14 ? `${last.slice(0, 13)}…` : last
}

// Pure projection for the TUI sidebar and footer strip.
export function buildSidebarModel(input: BuildSidebarInput): SidebarModel {
  const max = input.maxLines ?? 6
  const sections = input.sections ?? SIDEBAR_SECTIONS
  const sessionID = input.sessionID
  const all = input.rows
  const hints = sidebarHints({
    keySidebarBoard: input.keys?.keySidebarBoard ?? KEY_FLAT_DEFAULTS.keySidebarBoard,
    keySidebarOpen: input.keys?.keySidebarOpen ?? KEY_FLAT_DEFAULTS.keySidebarOpen,
    keySidebarJump: input.keys?.keySidebarJump ?? KEY_FLAT_DEFAULTS.keySidebarJump,
  })

  if (input.missingHome) {
    return {
      kind: "missing-home",
      strip: "Chief: not initialised",
      footer: "Chief: not initialised",
      sessionID,
      tasks: [],
      agents: [],
      trees: [],
      attention: { decide: [], findings: [], verifyFail: [], needsPr: [] },
      hints,
    }
  }

  // Child session: a task's bound session matches the viewed id, and this id is not a chief doc.
  const childRow = sessionID ? all.find((row) => row.session === sessionID) : undefined
  const isChiefDoc = Boolean(input.doc && sessionID && input.doc.session === sessionID)
  if (childRow && !isChiefDoc) {
    return {
      kind: "child",
      strip: statusStrip([childRow]),
      footer: footerStatusLine([childRow]),
      sessionID,
      tasks: [],
      agents: [],
      trees: [],
      attention: { decide: [], findings: [], verifyFail: [], needsPr: [] },
      child: {
        task: childRow.task,
        status: childRow.status,
        model: sidebarModelOf(childRow),
        docTitle: input.doc?.title,
      },
      hints,
    }
  }

  const keys = sessionDocKeys(sessionID, input.doc, input.docKeys)
  // Session view lists only tasks bound to this chief session. An empty binding stays empty.
  const scoped =
    input.sessionOnly !== false && sessionID
      ? filterRowsBySession(all, sessionID, keys)
      : [...all]

  const sessionClosed = input.doc?.status === "closed"
  const open = scoped.filter((row) => row.status !== "done")
  const strip = sessionClosed && open.length === 0 ? "Chief: session closed" : statusStrip(scoped)
  const footer = sessionClosed && open.length === 0 ? "Chief: session closed" : footerStatusLine(scoped)

  if (scoped.length === 0 && !input.doc) {
    return {
      kind: "empty",
      strip,
      footer,
      sessionID,
      tasks: [],
      agents: [],
      trees: [],
      attention: { decide: [], findings: [], verifyFail: [], needsPr: [] },
      hints,
    }
  }

  const byId = new Map(scoped.map((row) => [row.task, row]))
  const tasks: SidebarTaskLine[] = []
  if (sectionOn(sections, "tasks") || sectionOn(sections, "doc")) {
    if (input.doc?.tasks.length) {
      for (const entry of input.doc.tasks) {
        const row = byId.get(entry.id)
        const status = row?.status ?? entry.status ?? (entry.open ? "queued" : "done")
        tasks.push({
          id: entry.id,
          title: entry.title || entry.id,
          status,
          glyph: statusGlyph(status),
          session: row?.session,
          blockedBy: row?.blockedBy,
          ready: row?.ready,
        })
      }
    } else {
      for (const row of scoped) {
        if (row.status === "done") continue
        tasks.push({
          id: row.task,
          title: row.title || row.task,
          status: row.status,
          glyph: statusGlyph(row.status),
          session: row.session,
          blockedBy: row.blockedBy,
          ready: row.ready,
        })
      }
    }
  }

  const agents: SidebarAgentLine[] = []
  if (sectionOn(sections, "agents")) {
    for (const row of scoped) {
      if (!(row.status === "running" || row.status === "in-review" || row.status === "needs-decision" || row.status === "blocked"))
        continue
      if (!row.agent) continue
      agents.push({
        task: row.task,
        agent: row.agent,
        model: sidebarModelOf(row),
        tag: routeKindOf(row.label),
        session: row.session,
      })
    }
  }

  const trees: SidebarTreeLine[] = []
  if (sectionOn(sections, "trees") && !input.compact) {
    for (const row of scoped) {
      if (row.status === "done") continue
      if (row.worktree === "-" && row.branch === "-") continue
      trees.push({
        task: row.task,
        worktree: shortWorktree(row.worktree),
        branch: row.branch,
        ahead: row.ahead,
        pr: row.prNumber !== undefined ? `PR#${row.prNumber}` : row.prUrl ? "PR" : undefined,
      })
    }
  }

  const spend = sumOpenSpend(scoped)
  const spendLine =
    sectionOn(sections, "spend") && !input.compact && open.length
      ? formatSidebarSpend(spend, open.length)
      : undefined

  const decide = scoped.filter((row) => row.status === "needs-decision").map((row) => row.task)
  const findings = scoped.filter((row) => row.findings === "pending").map((row) => row.task)
  const verifyFail = scoped.filter((row) => row.verify === "fail").map((row) => row.task)
  const needsPrList = scoped.filter((row) => needsPr(row)).map((row) => row.task)

  const doc =
    sectionOn(sections, "doc") && input.doc
      ? { title: input.doc.title, problem: clipGoal(input.doc.problem), closed: input.doc.status === "closed" }
      : sectionOn(sections, "doc") && !input.doc
        ? { title: "No session" }
        : undefined

  return {
    kind: "chief",
    strip,
    footer,
    sessionID,
    doc,
    tasks: tasks.slice(0, max),
    agents: agents.slice(0, max),
    trees: trees.slice(0, max),
    spendLine,
    attention: sectionOn(sections, "attention")
      ? {
          decide: decide.slice(0, max),
          findings: findings.slice(0, max),
          verifyFail: verifyFail.slice(0, max),
          needsPr: needsPrList.slice(0, max),
        }
      : { decide: [], findings: [], verifyFail: [], needsPr: [] },
    hints,
  }
}

export function sidebarOverflow(total: number, shown: number) {
  if (total <= shown) return undefined
  return `+${total - shown} more`
}
