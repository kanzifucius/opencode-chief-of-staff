import { areaForRepo, formatAreaIssues, loadAreas } from "./areas.ts"
import type { Config } from "../config/resolve.ts"
import type { Store } from "../store/paths.ts"
import { displayModel, factsFor, listTasks, loadTask, readyTaskIds, statusFrom, statusLine, titleFromBrief, upsertTask } from "../store/tasks.ts"
import type { Worktree } from "../store/worktrees.ts"

const URGENCY: Record<string, number> = {
  "needs-decision": 0,
  "blocked": 1,
  "in-review": 2,
  "running": 3,
  "queued": 4,
  "done": 5,
}

export function statusTool(cfg: Config, store: Store) {
  const tasksPath = `${store.stateDir}/tasks`
  return {
    name: "task_status",
    description:
      `Refresh each task's status from git (and from its report, when it has one). Writes ${tasksPath}/<id>.md and prints one line per task (id, title, status, agent, …), decisions first. Pass a task id to refresh one task; omit it for every recorded worktree and task file. Closed tasks are absent: task_close deletes their files.`
      + (cfg.areas ? " When area files exist, groups the board by area." : ""),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: "Optional task id. Leave out to refresh every task." },
        base: { type: "string", description: `Branch to compare with. Leave out to use the commit the task started from (stored when the worktree was created). Falls back to ${cfg.statusBase} when that was not recorded.` },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { task?: string; base?: string }
      const base = input.base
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

      const withBlockers = (line: string, blockedBy: string[] | undefined) =>
        blockedBy?.length ? `${line}\tblocked_by=${blockedBy.join(",")}` : line
      const rows: { task: string; status: string; area: string; line: string }[] = []
      for (const task of [...ids].sort()) {
        const record = recorded.find((r) => r.task === task)
        const before = await loadTask(store, task)
        const repo = record?.repo ?? before?.repo
        const area = cfg.areas && repo ? (await areaForRepo(cfg, store.home, repo))?.name ?? "-" : "-"
        const title = before?.title || (await titleFromBrief(store, task)) || ""
        if (!record) {
          const status = before?.status ?? "queued"
          await upsertTask(store, task, { status, ...(title ? { title } : {}) })
          const label = title && title !== task ? title : "-"
          const agent = before?.agent?.trim() || "-"
          const model = displayModel(before) || "-"
          const match = before?.modelMatch || "-"
          rows.push({
            task,
            status,
            area,
            line: withBlockers(
              `${task}\t${label}\t${status}\t${agent}\t${model}\t${match}\t-\t-\t-\tahead=0\tbehind=0\t-\t(no worktree)`,
              before?.blockedBy,
            ),
          })
          continue
        }
        const facts = await factsFor(store, record, base, cfg.statusBase)
        const status = await statusFrom(store, facts, before, cfg.routing === "profile")
        await upsertTask(store, task, {
          status,
          repo: facts.repo,
          worktree: facts.worktree,
          branch: facts.branch,
          ...(title ? { title } : {}),
        })
        rows.push({
          task,
          status,
          area,
          line: withBlockers(
            statusLine(facts, status, title, before?.agent, {
              display: displayModel(before),
              match: before?.modelMatch,
            }),
            before?.blockedBy,
          ),
        })
      }

      const areaIssues = cfg.areas ? (await loadAreas(cfg, store.home)).issues : []
      const migration = formatAreaIssues(areaIssues)
      const suffix = migration ? `\n\n${migration}` : ""
      const ready = input.task ? [] : readyTaskIds(await listTasks(store))
      const readyLine = ready.length ? `\nReady: ${ready.join(", ")}` : ""
      const useAreas = cfg.areas && rows.some((r) => r.area !== "-")
      if (useAreas) {
        rows.sort((a, b) => a.area.localeCompare(b.area) || (URGENCY[a.status] ?? 9) - (URGENCY[b.status] ?? 9) || a.task.localeCompare(b.task))
        const lines: string[] = []
        let current = ""
        for (const row of rows) {
          if (row.area !== current) {
            current = row.area
            lines.push(`# ${current}`)
          }
          lines.push(row.line)
        }
        return {
          content: `task\ttitle\tstatus\tagent\tmodel\tmatch\trepo\tbranch\ttree\tahead\tbehind\tlast\tworktree\n${lines.join("\n")}\nUpdated ${tasksPath}/. Grouped by area; report decisions and blocked tasks first.${readyLine}${suffix}`,
        }
      }

      rows.sort((a, b) => (URGENCY[a.status] ?? 9) - (URGENCY[b.status] ?? 9) || a.task.localeCompare(b.task))
      return {
        content: `task\ttitle\tstatus\tagent\tmodel\tmatch\trepo\tbranch\ttree\tahead\tbehind\tlast\tworktree\n${rows.map((r) => r.line).join("\n")}\nUpdated ${tasksPath}/. Report decisions and blocked tasks first.${readyLine}${suffix}`,
      }
    },
  }
}
