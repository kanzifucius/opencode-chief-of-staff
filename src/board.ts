import { readFile } from "node:fs/promises"
import path from "node:path"
import type { Config } from "./config.ts"
import { findHome, fromHome, openStore, resolveStateDir, type Store } from "./state.ts"
import { factsFor, listTasks, titleFromBrief } from "./tasks.ts"
import { initAt, SCOPE_FORM, scopeOf, type ScopeChoice } from "./init.ts"
import type { Worktree } from "./worktrees.ts"

// The lines a brief must show. A missing one is named at the top of the brief screen
// and refuses [impl/*] / [review] in the router.
export const BRIEF_HEADINGS = ["Goal", "Scope", "Done when"] as const

// A Done when: line must name something runnable — not a bare claim like "true" or "done".
const RUNNABLE =
  /`[^`]+`|\b(?:npm|pnpm|yarn|bunx?|npx|make|cargo|pytest|vitest|jest|deno|mvn|gradle|dotnet|tox|rake|bazel|cmake|just|task|go)\b|(?:^|\s)(?:\.\/|bin\/|scripts\/)\S+/i

export function doneWhenRunnable(line: string) {
  return RUNNABLE.test(line.trim())
}

// Missing Goal / Scope / Done when headings, or a Done when that names no runnable check.
export function briefGaps(text: string | undefined): string[] {
  const gaps: string[] = []
  for (const heading of BRIEF_HEADINGS) {
    if (!text || !new RegExp(`^${heading}:`, "im").test(text)) gaps.push(heading)
  }
  if (gaps.includes("Done when") || !text) return gaps
  const body = /^Done when:\s*(.*)$/im.exec(text)?.[1]?.trim() ?? ""
  if (!body || !doneWhenRunnable(body)) gaps.push("Done when (needs a runnable check, e.g. `npm test`)")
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
}

export type BoardDialog = {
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

function place(home: string, value: string | undefined) {
  if (!value) return "-"
  return path.isAbsolute(value) ? fromHome(home, value) : value
}

// Reads the task record and, when a worktree is recorded, how far HEAD is ahead of the stored base.
// Does not write the task, the brief, or a log. Closed tasks are absent: task_close deletes their files.
export async function taskRows(store: Store): Promise<TaskRow[]> {
  const files = await listTasks(store)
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
    })
  }
  return rows
}

export function boardLabel(row: Pick<TaskRow, "task" | "title" | "status">) {
  const name = row.title && row.title !== row.task ? `${row.task} — ${row.title}` : row.task
  return `${name}  ${row.status}`
}

// Compact strip for the TUI footer / status toast: open count and decisions first.
export function statusStrip(rows: readonly Pick<TaskRow, "task" | "title" | "status">[]) {
  const open = rows.filter((row) => row.status !== "done")
  if (open.length === 0) return "Chief: no open tasks"
  const decide = open.filter((row) => row.status === "needs-decision")
  const blocked = open.filter((row) => row.status === "blocked")
  const running = open.filter((row) => row.status === "running" || row.status === "in-review")
  const parts = [`Chief: ${open.length} open`]
  if (decide.length) {
    const sample = decide
      .slice(0, 2)
      .map((row) => (row.title && row.title !== row.task ? row.title : row.task))
      .join(", ")
    parts.push(`decide ${decide.length}${sample ? ` (${sample}${decide.length > 2 ? ",…" : ""})` : ""}`)
  }
  if (blocked.length) parts.push(`blocked ${blocked.length}`)
  if (running.length) parts.push(`active ${running.length}`)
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

// First screen: the task list. Second: the brief for the chosen task. Escape closes the list.
export async function presentBoard(dialog: BoardDialog, store: Store, install: () => Promise<void>) {
  for (;;) {
    const rows = await taskRows(store)
    if (rows.length === 0) {
      await dialog.alert({ title: "Chief of staff", message: `No tasks in ${store.stateDir}/tasks.` })
      return
    }
    const picked = await dialog.select({
      title: "Tasks",
      options: rows.map((row) => ({
        title: boardLabel(row),
        value: row.task,
        description: `${row.worktree}  ${row.branch}  ahead=${row.ahead} of ${row.base}`,
      })),
      actions: [
        {
          bind: "i",
          title: "Install",
          selection: "none",
          onTrigger: () => {
            void install()
          },
        },
      ],
    })
    if (!picked) return
    const text = await readFile(store.file("briefs", `${picked}.md`), "utf8").catch(() => undefined)
    const row = rows.find((item) => item.task === picked)
    const heading = row?.title && row.title !== picked ? `${picked} — ${row.title}` : picked
    await dialog.alert({ title: heading, message: briefScreen(picked, text) })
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
  return initAt(here, store, resolved, setDefault, () => askScope(dialog), "tui")
}
