import { readFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "./config.ts"
import { KEY_FLAT_DEFAULTS, bindOf } from "./keys.ts"
import {
  briefKeysForSession,
  findSessionBrief,
  loadSessionBrief,
  resolveTaskBrief,
  sessionBriefPath,
} from "./sessions.ts"
import { findHome, fromHome, openStore, resolveStateDir, type Store } from "./state.ts"
import type { TaskSpend } from "./cost.ts"
import { factsFor, listTasks, openBlockers, titleFromBrief, type Findings, type TaskStatus } from "./tasks.ts"
import { initAt, SCOPE_FORM, scopeOf, type ScopeChoice } from "./init.ts"
import type { Worktree } from "./worktrees.ts"

// The lines a brief must show. A missing one is named at the top of the brief screen
// and refuses [impl/*] / [review] in the router.
export const BRIEF_HEADINGS = ["Goal", "Scope", "Done when"] as const

// A Done when: line must name something runnable — not a bare claim like "true" or "done".
const RUNNABLE =
  /`[^`]+`|\b(?:npm|pnpm|yarn|bunx?|npx|make|cargo|pytest|vitest|jest|deno|mvn|gradle|dotnet|tox|rake|bazel|cmake|just|task|go)\b|(?:^|\s)(?:\.\/|bin\/|scripts\/)\S+/i

/** Exact accepted form shown in gate / board errors when Done when is missing or not runnable. */
export const DONE_WHEN_ACCEPTED_FORMAT =
  "Done when: `npm test` (backtick a command), or Done when: npm test (name a runner such as npm/pnpm/yarn/bun/npx/make/cargo/pytest/vitest/jest/go), or a path under ./ bin/ or scripts/"

export function doneWhenRunnable(line: string) {
  return RUNNABLE.test(line.trim())
}

// Missing or blank Goal / Scope / Done when, or a Done when that names no runnable check.
export function briefGaps(text: string | undefined): string[] {
  const gaps: string[] = []
  for (const heading of BRIEF_HEADINGS) {
    if (!text || !new RegExp(`^${heading}:`, "im").test(text)) {
      gaps.push(heading)
      continue
    }
    // A bare `Goal:` / `Scope:` line (fresh brief_ensure) is not filled in.
    if (heading === "Goal" || heading === "Scope") {
      const body = new RegExp(`^${heading}:[ \\t]*(.*)$`, "im").exec(text)?.[1]?.trim() ?? ""
      if (!body) gaps.push(heading)
    }
  }
  if (gaps.includes("Done when") || !text) return gaps
  // Same-line whitespace only after the colon (do not let `\s*` eat the next heading).
  const body = /^Done when:[ \t]*(.*)$/im.exec(text)?.[1]?.trim() ?? ""
  if (!body || !doneWhenRunnable(body)) {
    gaps.push(`Done when (accepted form: ${DONE_WHEN_ACCEPTED_FORMAT})`)
  }
  return gaps
}

export type TaskRow = {
  task: string
  title: string
  status: string
  worktree: string
  branch: string
  ahead: string
  base: string
  // Last routed agent id from the task record (built-in or user-defined).
  agent?: string
  // Session brief file key when the task is bound via brief_session (slug or first OpenCode id).
  briefSession?: string
  // Bound child OpenCode session id, when recorded.
  session?: string
  // Last routed label (impl/low, agent/pr, custom map key, …).
  label?: string
  tier?: string
  model?: string
  modelActual?: string
  modelResolved?: string
  modelMatch?: "match" | "mismatch" | "unknown"
  spend?: TaskSpend
  verify?: "pass" | "fail"
  verifyDetail?: string
  load?: "light" | "heavy"
  complexity?: "low" | "normal" | "high"
  stakes?: "low" | "high"
  review?: "finished"
  findings?: Findings
  prUrl?: string
  prNumber?: number
  prDraft?: boolean
  branchPushed?: boolean
  blockedBy?: string[]
  // True when every named blocker is done or closed. A task with no blockers is ready.
  ready?: boolean
}

export type BoardColumnId = "queued" | "running" | "blocked" | "decide" | "review" | "done"

export type BoardColumn = {
  id: BoardColumnId
  title: string
  status: TaskStatus
  rows: TaskRow[]
}

export type BoardCursor = {
  windowStart: number
  column: number
  card: number
}

export type BoardRenderProps = {
  rows: readonly TaskRow[]
  width: number
  onPick: (task: string) => void
  onInstall: () => void
  onDismiss: () => void
  keys?: {
    keyBoardLeft?: string
    keyBoardRight?: string
    keyBoardUp?: string
    keyBoardDown?: string
    keyBoardOpen?: string
    keyBoardInstall?: string
    keyBoardDismiss?: string
  }
}

export type BoardRenderFactory = (props: BoardRenderProps) => () => unknown

export type BoardDialog = {
  show?(render: () => unknown, onClose?: () => void): void
  set?(options: { size?: "medium" | "large" | "xlarge"; centered?: boolean }): void
  clear?(): void
  select<Value>(options: {
    title: string
    options: readonly { title: string; value: Value; description?: string }[]
    current?: Value
    actions?: readonly {
      bind: string
      title: string
      selection: "none"
      onTrigger: () => void
    }[]
  }): Promise<Value | undefined>
  alert(options: { title: string; message: string }): Promise<void>
}

export const BOARD_COLUMNS: readonly { id: BoardColumnId; title: string; status: TaskStatus }[] = [
  { id: "queued", title: "Queued", status: "queued" },
  { id: "running", title: "Running", status: "running" },
  { id: "blocked", title: "Blocked", status: "blocked" },
  { id: "decide", title: "Decide", status: "needs-decision" },
  { id: "review", title: "Review", status: "in-review" },
  { id: "done", title: "Done", status: "done" },
]

function place(home: string, value: string | undefined) {
  if (!value) return "-"
  return path.isAbsolute(value) ? fromHome(home, value) : value
}

function shortLevel(level: "low" | "normal" | "high" | undefined) {
  if (level === "low") return "low"
  if (level === "normal") return "mid"
  if (level === "high") return "hi"
  return undefined
}

// Reads the task record and, when a worktree is recorded, how far HEAD is ahead of the stored base.
// Does not write the task, the brief, or a log. Closed tasks are absent: task_close deletes their files.
export async function taskRows(store: Store): Promise<TaskRow[]> {
  const files = await listTasks(store)
  const byId = new Map(files.map((file) => [file.task, file]))
  const trees = await store.all<Worktree>("worktrees")
  const ids = new Set<string>([...files.map((file) => file.task), ...trees.map((tree) => tree.task)])
  const rows: TaskRow[] = []
  for (const task of [...ids].sort()) {
    const file = files.find((item) => item.task === task)
    const tree = trees.find((item) => item.task === task)
    let ahead = "-"
    let base = file?.base ?? tree?.base ?? "-"
    if (tree) {
      const facts = await factsFor(store, tree)
      if (facts.exists) ahead = String(facts.ahead)
      if (base === "-") base = facts.base
    }
    const title = file?.title || (await titleFromBrief(store, task)) || ""
    rows.push({
      task,
      title,
      status: file?.status ?? "queued",
      worktree: place(store.home, file?.worktree ?? tree?.path),
      branch: file?.branch ?? tree?.branch ?? "-",
      ahead,
      base,
      agent: file?.agent,
      briefSession: file?.briefSession,
      session: file?.session,
      label: file?.label,
      tier: file?.tier,
      model: file?.model,
      modelActual: file?.modelActual,
      modelResolved: file?.modelResolved,
      modelMatch: file?.modelMatch,
      spend: file?.spend,
      verify: file?.verify,
      verifyDetail: file?.verifyDetail,
      load: file?.size?.load,
      complexity: file?.complexity?.level,
      stakes: file?.stakes,
      review: file?.review,
      findings: file?.findings,
      prUrl: file?.prUrl,
      prNumber: file?.prNumber,
      prDraft: file?.prDraft,
      branchPushed: file?.branchPushed,
      blockedBy: file?.blockedBy,
      ready: openBlockers(file?.blockedBy, byId).length === 0,
    })
  }
  return rows
}

// Optional board filter: tasks bound to briefs visible to this OpenCode chief session.
// `briefKeys` should include the file key / slug for every brief that lists sessionID in sessions:.
export function filterRowsBySession(
  rows: readonly TaskRow[],
  sessionID: string | undefined,
  briefKeys?: ReadonlySet<string>,
) {
  if (!sessionID) return [...rows]
  const keys = briefKeys ?? new Set([sessionID])
  return rows.filter((row) => {
    const session = row.briefSession
    return Boolean(session) && keys.has(session ?? "")
  })
}

export { briefKeysForSession }

export function boardLabel(row: Pick<TaskRow, "task" | "title" | "status">) {
  const name = row.title && row.title !== row.task ? `${row.task} — ${row.title}` : row.task
  return `${name}  ${row.status}`
}

export function columnHeading(column: Pick<BoardColumn, "title" | "rows">) {
  return column.rows.length ? `${column.title}(${column.rows.length})` : column.title
}

export function groupColumns(rows: readonly TaskRow[]): BoardColumn[] {
  return BOARD_COLUMNS.map((column) => ({
    ...column,
    rows: rows.filter((row) => row.status === column.status),
  }))
}

// Six columns need roughly 100+ cols. Prefer a sliding window over horizontal chrome.
export function columnWindowCount(width: number) {
  if (width >= 100) return BOARD_COLUMNS.length
  if (width >= 88) return 3
  return 2
}

export function dialogSizeFor(width: number): "medium" | "large" | "xlarge" {
  if (width >= 116) return "xlarge"
  if (width >= 88) return "large"
  return "medium"
}

export function clampCursor(columns: readonly BoardColumn[], cursor: BoardCursor, width: number): BoardCursor {
  const windowSize = columnWindowCount(width)
  const maxStart = Math.max(0, columns.length - windowSize)
  const windowStart = Math.min(Math.max(0, cursor.windowStart), maxStart)
  const column = Math.min(Math.max(0, cursor.column), Math.max(0, columns.length - 1))
  const cards = columns[column]?.rows.length ?? 0
  const card = cards === 0 ? 0 : Math.min(Math.max(0, cursor.card), cards - 1)
  return { windowStart, column, card }
}

export function visibleColumns(columns: readonly BoardColumn[], cursor: BoardCursor, width: number) {
  const next = clampCursor(columns, cursor, width)
  const count = columnWindowCount(width)
  return {
    cursor: next,
    columns: columns.slice(next.windowStart, next.windowStart + count),
  }
}

export function moveColumn(columns: readonly BoardColumn[], cursor: BoardCursor, width: number, delta: number): BoardCursor {
  const nextColumn = Math.min(Math.max(0, cursor.column + delta), Math.max(0, columns.length - 1))
  const windowSize = columnWindowCount(width)
  let windowStart = cursor.windowStart
  if (nextColumn < windowStart) windowStart = nextColumn
  if (nextColumn >= windowStart + windowSize) windowStart = nextColumn - windowSize + 1
  return clampCursor(columns, { windowStart, column: nextColumn, card: 0 }, width)
}

export function moveCard(columns: readonly BoardColumn[], cursor: BoardCursor, width: number, delta: number): BoardCursor {
  const cards = columns[cursor.column]?.rows.length ?? 0
  if (cards === 0) return clampCursor(columns, cursor, width)
  const card = Math.min(Math.max(0, cursor.card + delta), cards - 1)
  return clampCursor(columns, { ...cursor, card }, width)
}

export function selectedRow(columns: readonly BoardColumn[], cursor: BoardCursor) {
  return columns[cursor.column]?.rows[cursor.card]
}

export function cardFlags(
  row: Pick<TaskRow, "review" | "findings" | "prNumber" | "prUrl" | "branchPushed" | "modelMatch">,
) {
  const flags: string[] = []
  if (row.review === "finished") flags.push("★R")
  if (row.findings === "pending") flags.push("!")
  if (row.modelMatch === "mismatch") flags.push("model!")
  if (row.prNumber !== undefined) flags.push(`PR#${row.prNumber}`)
  else if (row.prUrl) flags.push("PR")
  else if (row.branchPushed) flags.push("pushed")
  return flags.join(" ")
}

// Done work with commits ahead of base and no recorded PR is ready for task_pr.
export function needsPr(row: Pick<TaskRow, "status" | "ahead" | "prUrl" | "findings" | "verify">) {
  if (row.status !== "done") return false
  if (row.prUrl) return false
  if (row.findings === "pending") return false
  if (row.verify === "fail") return false
  const ahead = Number(row.ahead)
  return Number.isFinite(ahead) && ahead > 0
}

export function cardTitle(row: Pick<TaskRow, "task" | "title">) {
  if (row.title && row.title !== row.task) {
    const clipped = row.title.length > 14 ? `${row.title.slice(0, 13)}…` : row.title
    return `${row.task} ${clipped}`
  }
  return row.task
}

// Compact card body for a column cell (matches the design mock-up lines).
export function cardLines(row: TaskRow) {
  const load = row.load ?? "-"
  const complexity = shortLevel(row.complexity) ?? "-"
  const stakes = row.stakes ? `stakes ${row.stakes === "high" ? "hi" : "lo"}` : "stakes -"
  const flags = cardFlags(row)
  const ahead = `ahead ${row.ahead}${flags ? ` ${flags}` : ""}`
  const lines = [cardTitle(row)]
  // Only add a line when the task record has an agent, so cards stay short for unset tasks.
  if (row.agent) lines.push(row.agent)
  const shown = row.modelResolved || row.modelActual || row.model
  if (shown) {
    const clipped = shown.length > 22 ? `${shown.slice(0, 21)}…` : shown
    lines.push(row.modelMatch === "mismatch" ? `model! ${clipped}` : clipped)
  }
  lines.push(`${load} ${complexity}`, stakes, row.branch === "-" ? "-" : row.branch, ahead)
  if (row.blockedBy?.length) {
    const waiting = row.ready === false ? "waiting" : "ready"
    lines.push(`${waiting} · blocked by ${row.blockedBy.join(", ")}`)
  }
  return lines
}

export function initialCursor(columns: readonly BoardColumn[], width: number): BoardCursor {
  const prefer = (["needs-decision", "blocked", "running", "in-review", "queued", "done"] as const)
    .map((status) => columns.findIndex((column) => column.status === status && column.rows.length > 0))
    .find((index) => index >= 0)
  const column = prefer ?? columns.findIndex((item) => item.rows.length > 0)
  return clampCursor(columns, { windowStart: 0, column: column < 0 ? 0 : column, card: 0 }, width)
}

function stripSample(row: Pick<TaskRow, "task" | "title" | "agent">) {
  const name = row.title && row.title !== row.task ? row.title : row.task
  return row.agent ? `${name} · ${row.agent}` : name
}

// Compact strip for the TUI footer / status toast: open count and decisions first.
export function statusStrip(rows: readonly Pick<TaskRow, "task" | "title" | "status" | "agent">[]) {
  const open = rows.filter((row) => row.status !== "done")
  if (open.length === 0) return "Chief: no open tasks"
  const decide = open.filter((row) => row.status === "needs-decision")
  const blocked = open.filter((row) => row.status === "blocked")
  const running = open.filter((row) => row.status === "running" || row.status === "in-review")
  const parts = [`Chief: ${open.length} open`]
  if (decide.length) {
    const sample = decide.slice(0, 2).map(stripSample).join(", ")
    parts.push(`decide ${decide.length}${sample ? ` (${sample}${decide.length > 2 ? ",…" : ""})` : ""}`)
  }
  if (blocked.length) parts.push(`blocked ${blocked.length}`)
  if (running.length) {
    const agents = [...new Set(running.map((row) => row.agent).filter(Boolean))] as string[]
    // Name the agent only when a single distinct id is active, so the strip stays short.
    const via = agents.length === 1 ? ` via ${agents[0]}` : ""
    parts.push(`active ${running.length}${via}`)
  }
  return parts.join(" · ")
}

export function needsDecision(rows: readonly Pick<TaskRow, "status">[]) {
  return rows.some((row) => row.status === "needs-decision")
}

export function briefScreen(task: string, text: string | undefined) {
  const missing = briefGaps(text)
  const head = missing.length
    ? missing.map((heading) => `Missing: ${heading}`).join("\n")
    : "Goal, Scope and Done when are present."
  const body = text?.trim() ? text.trimEnd() : "(no brief)"
  return `${head}\n\n${body}`
}

// Enter on a card: task slice (AC + Done when) plus a one-line link to the session brief title.
export function taskSliceScreen(input: {
  task: string
  text: string | undefined
  source?: "session" | "legacy"
  sessionTitle?: string
  sessionPath?: string
  ac?: string
}) {
  const missing = briefGaps(input.text)
  const head = missing.length
    ? missing.map((heading) => `Missing: ${heading}`).join("\n")
    : "Goal, Scope and Done when are present."
  const link =
    input.source === "session" && input.sessionTitle
      ? `Session brief: ${input.sessionTitle}${input.sessionPath ? ` (${input.sessionPath})` : ""}`
      : input.source === "legacy"
        ? "Legacy per-task brief (no session binding)."
        : undefined
  const body = input.text?.trim() ? input.text.trimEnd() : "(no brief)"
  const ac = input.ac ? `\nAC: ${input.ac}` : ""
  return [head, link, "", body + ac].filter((line) => line !== undefined).join("\n")
}

export function sessionBriefScreen(title: string, text: string | undefined) {
  const body = text?.trim() ? text.trimEnd() : "(no session brief)"
  return `Session brief: ${title}\n\n${body}`
}

async function pickWithSelect(
  dialog: BoardDialog,
  rows: TaskRow[],
  install: () => Promise<void>,
  installBind: string,
) {
  const bind = bindOf(installBind)
  return dialog.select({
    title: "Tasks",
    options: rows.map((row) => ({
      title: boardLabel(row),
      value: row.task,
      description: `${row.worktree}  ${row.branch}  ahead=${row.ahead} of ${row.base}`,
    })),
    ...(bind === false
      ? {}
      : {
          actions: [
            {
              bind,
              title: "Install",
              selection: "none" as const,
              onTrigger: () => {
                void install()
              },
            },
          ],
        }),
  })
}

async function pickWithKanban(
  dialog: BoardDialog,
  rows: TaskRow[],
  install: () => Promise<void>,
  width: number,
  renderBoard: BoardRenderFactory,
  keys: BoardRenderProps["keys"],
) {
  return new Promise<string | undefined>((resolve) => {
    let settled = false
    const finish = (value: string | undefined) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    dialog.show!(
      renderBoard({
        rows,
        width,
        keys,
        onPick: (task) => {
          finish(task)
          dialog.clear?.()
        },
        onInstall: () => {
          void install()
        },
        onDismiss: () => {
          finish(undefined)
          dialog.clear?.()
        },
      }),
      () => finish(undefined),
    )
    dialog.set?.({ size: dialogSizeFor(width), centered: true })
  })
}

export type PresentBoardOptions = {
  width?: number
  renderBoard?: BoardRenderFactory
  // When set, only show tasks bound to briefs for this OpenCode chief session.
  sessionFilter?: string
  // File keys / slugs for briefs attached to sessionFilter (from briefKeysForSession).
  sessionBriefKeys?: ReadonlySet<string>
  // Stub-host tests inject a pick without hosting OpenTUI/Solid.
  pick?: (rows: TaskRow[]) => Promise<string | undefined>
  // After the task slice, optionally show the full session brief checklist (read-only).
  showSessionBrief?: boolean
  // Optional board keybinds from plugin options (keys.*).
  keys?: BoardRenderProps["keys"] & { keyBoardInstall?: string }
}

// First screen: the kanban board (or a select fallback). Second: the task slice (and optional session brief).
export async function presentBoard(
  dialog: BoardDialog,
  store: Store,
  install: () => Promise<void>,
  options: PresentBoardOptions = {},
) {
  const width = options.width ?? 116
  for (;;) {
    const all = await taskRows(store)
    const briefKeys =
      options.sessionBriefKeys ??
      (options.sessionFilter ? await briefKeysForSession(store, options.sessionFilter) : undefined)
    const rows = filterRowsBySession(all, options.sessionFilter, briefKeys)
    if (rows.length === 0) {
      const hint = options.sessionFilter
        ? `No tasks for session ${options.sessionFilter} in ${store.stateDir}/tasks.`
        : `No tasks in ${store.stateDir}/tasks.`
      await dialog.alert({ title: "Chief of staff", message: hint })
      return
    }
    const installBind = options.keys?.keyBoardInstall ?? KEY_FLAT_DEFAULTS.keyBoardInstall
    const picked = options.pick
      ? await options.pick(rows)
      : dialog.show && options.renderBoard
        ? await pickWithKanban(dialog, rows, install, width, options.renderBoard, options.keys)
        : await pickWithSelect(dialog, rows, install, installBind)
    if (!picked) return
    const row = rows.find((item) => item.task === picked)
    const resolved = await resolveTaskBrief(store, picked, row?.briefSession)
    const sessionBrief = row?.briefSession
      ? (await findSessionBrief(store, row.briefSession)) ??
        (await loadSessionBrief(store, row.briefSession))
      : undefined
    const heading = row?.title && row.title !== picked ? `${picked} — ${row.title}` : picked
    await dialog.alert({
      title: heading,
      message: taskSliceScreen({
        task: picked,
        text: resolved?.text,
        source: resolved?.source,
        sessionTitle: sessionBrief?.title,
        sessionPath: resolved?.source === "session" ? resolved.path : undefined,
        ac: resolved?.entry?.ac,
      }),
    })
    if (options.showSessionBrief !== false && sessionBrief) {
      const raw = await readFile(sessionBriefPath(store, sessionBrief.session), "utf8").catch(() => undefined)
      await dialog.alert({
        title: sessionBrief.title,
        message: sessionBriefScreen(sessionBrief.title, raw),
      })
    }
  }
}

// The same local-or-global question as /chief-init. Confirming, or leaving the default, stays local.
export async function askScope(dialog: BoardDialog): Promise<ScopeChoice> {
  const choice = await dialog.select({
    title: SCOPE_FORM.title,
    current: SCOPE_FORM.field.default,
    options: SCOPE_FORM.field.options.map((option) => ({
      title: option.label,
      value: option.value,
      description: option.description,
    })),
  })
  if (choice === undefined) return "cancel"
  return scopeOf(choice)
}

// The TUI cannot switch the live default agent. The config file still records it.
export async function tuiSetDefault(): Promise<void> {
  throw new Error("start a new session to use chief")
}

export async function installFromPrompt(here: string, cfg: Config, dialog: BoardDialog, setDefault: () => Promise<void> = tuiSetDefault) {
  const found = await findHome(here, cfg)
  const stateDir = found.home ? await resolveStateDir(found.home, cfg) : undefined
  const store = found.home && stateDir ? openStore(found.home, stateDir) : undefined
  const resolved = stateDir ? { ...cfg, stateDir } : cfg
  return initAt(here, store, resolved, setDefault, () => askScope(dialog), "tui", "skip", {
    askPermissions: async () => {
      const choice = await dialog.select({
        title: "Write the proposed agent permissions?",
        current: "keep",
        options: [
          { title: "Accept the proposal", value: "accept" },
          { title: "Accept the strict default", value: "strict" },
          { title: "Keep current permissions", value: "keep" },
        ],
      })
      if (choice === undefined) return "cancel"
      if (choice === "accept" || choice === "strict" || choice === "keep") return choice
      return "keep"
    },
  })
}
