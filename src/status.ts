import type { Config } from "./config.ts"
import type { Store } from "./state.ts"
import { factsFor, listTasks, loadTask, statusFrom, statusLine, upsertTask } from "./tasks.ts"
import type { Worktree } from "./worktrees.ts"

const URGENCY: Record<string, number> = {
  "needs-decision": 0,
  "blocked": 1,
  "in-review": 2,
  "running": 3,
  "queued": 4,
  "done": 5,
}

export function statusTool(cfg: Config, store: Store) {
  return {
    name: "task_status",
    description:
      "Refresh each task's status from git (and from its report, when it has one). Writes state/tasks/<id>.md and prints one line per task, decisions first. Pass a task id to refresh one task; omit it for every recorded worktree and task file.",
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: "Optional task id. Leave out to refresh every task." },
        base: { type: "string", description: `Branch each worktree is compared to. Defaults to ${cfg.statusBase}.` },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { task?: string; base?: string }
      const base = input.base ?? cfg.statusBase
      const recorded = await store.all<Worktree>("worktrees")
      const files = await listTasks(store)
      const ids = new Set<string>([
        ...recorded.map((r) => r.task),
        ...files.map((f) => f.task),
        ...(input.task ? [input.task] : []),
      ])
      if (input.task) {
        ids.clear()
        ids.add(input.task)
      }
      if (ids.size === 0) return { content: "No tasks recorded. Call task_worktree or write a brief first." }

      const lines: string[] = []
      const rows: { task: string; status: string; line: string }[] = []
      for (const task of [...ids].sort()) {
        const record = recorded.find((r) => r.task === task)
        const before = await loadTask(store, task)
        if (!record) {
          const status = before?.status ?? "queued"
          await upsertTask(store, task, { status })
          rows.push({ task, status, line: `${task}\t${status}\t-\t-\t-\tahead=0\tbehind=0\t-\t(no worktree)` })
          continue
        }
        const facts = await factsFor(store, record, base)
        const status = await statusFrom(store, facts, before)
        await upsertTask(store, task, {
          status,
          repo: facts.repo,
          worktree: facts.worktree,
          branch: facts.branch,
        })
        rows.push({ task, status, line: statusLine(facts, status) })
      }
      rows.sort((a, b) => (URGENCY[a.status] ?? 9) - (URGENCY[b.status] ?? 9) || a.task.localeCompare(b.task))
      for (const row of rows) lines.push(row.line)
      await store.record({ event: "status", tasks: rows.map((r) => ({ task: r.task, status: r.status })), base })
      return {
        content: `task\tstatus\trepo\tbranch\ttree\tahead\tbehind\tlast\tworktree\n${lines.join("\n")}\nUpdated state/tasks/. Report decisions and blocked tasks first.`,
      }
    },
  }
}
