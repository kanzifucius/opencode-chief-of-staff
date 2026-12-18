import { acceptanceBlock } from "../policy/completion.ts"
import { listTaskHistory } from "../store/history.ts"
import { areaForRepo, formatAreaIssues, loadAreas } from "./areas.ts"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import type { Store } from "../store/paths.ts"
import { displayModel, factsFor, listTasks, loadTask, dependencyIndex, isOrphanTask, missingAdvice, statusFromFacts, statusLine, upsertTask } from "../store/tasks.ts"
import { listWorktrees, type Worktree } from "../store/worktrees.ts"
import { setBlockedBy } from "../application/blockers.ts"
import { folderForDoc } from "../store/layout.ts"

const URGENCY: Record<string, number> = {
  "needs-decision": 0,
  "blocked": 1,
  "in-review": 2,
  "running": 3,
  "queued": 4,
  "done": 5,
}

const STATUS_HEADER =
  "task\ttitle\tstatus\tagent\tmodel\tmatch\trepo\tbranch\ttree\tahead\tbehind\tlast\tworktree\tsession_key\tdoc_path\tpr_url"

async function docAndPr(store: Store, task: { sessionKey?: string; prUrl?: string } | undefined) {
  const key = task?.sessionKey?.trim()
  const folder = key ? await folderForDoc(store, key).catch(() => undefined) : undefined
  return [key || "-", folder ? `${folder}/spec.md` : "-", task?.prUrl?.trim() || "-"].join("\t")
}

export function statusTool(cfg: Config, store: Store) {
  const tasksPath = `${store.stateDir}/sessions`
  return {
    name: "task_status",
    description: renderTemplate("tools/status.md", { tasksPath }) + renderTemplate("tools/status-areas.md"),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/status-task.md") },
        base: { type: "string", description: renderTemplate("tools/status-base.md", { statusBase: cfg.statusBase }) },
        blockedBy: {
          type: "array",
          items: { type: "string" },
          description: "With task: replace that open task's blockedBy list (an empty list clears it). Blockers must be tasks on the same session; no cycles.",
        },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = (raw ?? {}) as { task?: string; base?: string; blockedBy?: unknown }
      const base = input.base
      let edited = ""
      if (input.blockedBy !== undefined) {
        if (!input.task) throw new Error("blockedBy needs task: name the open task whose blockers to replace.")
        edited = await setBlockedBy(store, input.task, input.blockedBy)
      }
      const recorded = await listWorktrees(store)
      const files = await listTasks(store)
      const ids = new Set<string>([
        ...recorded.map((r) => r.task),
        ...files.map((f) => f.task),
      ])
      if (input.task) {
        if (!ids.has(input.task)) {
          const [record] = await listTaskHistory(store, input.task)
          if (record) return { content: `${input.task}: ${record.terminal} (${record.closedAt})` }
          if (files.some(file => file.blockedBy?.includes(input.task!))) {
            return { content: `${input.task}: missing. ${missingAdvice}` }
          }
        }
        ids.clear()
        ids.add(input.task)
      }
      if (ids.size === 0) return { content: "No tasks recorded. Call task_worktree or write a session first." }

      const withBlockers = (line: string, blockedBy: string[] | undefined) =>
        blockedBy?.length ? `${line}\tblocked_by=${blockedBy.join(",")}` : line
      const rows: { task: string; status: string; area: string; line: string }[] = []
      for (const task of [...ids].sort()) {
        const record = recorded.find((r) => r.task === task)
        const before = await loadTask(store, task)
        const repo = record?.repo ?? before?.repo
        const area = repo ? (await areaForRepo(cfg, store.home, repo))?.name ?? "-" : "-"
        const title = before?.title || ""
        if (!record) {
          const { status } = await upsertTask(store, task, (latest) =>
            !latest?.title && title ? { title } : {},
          )
          const label = title && title !== task ? title : "-"
          const agent = before?.agent?.trim() || "-"
          const model = displayModel(before) || "-"
          const match = before?.modelMatch || "-"
          rows.push({
            task,
            status,
            area,
            line: withBlockers(
              `${task}\t${label}\t${status}\t${agent}\t${model}\t${match}\t-\t-\t-\tahead=0\tbehind=0\t-\t(no worktree)\t${await docAndPr(store, before)}`,
              before?.blockedBy,
            ),
          })
          continue
        }
        const facts = await factsFor(store, record, base, cfg.statusBase)
        const { status } = await upsertTask(store, task, async (latest) => ({
          status: statusFromFacts(facts, latest),
          repo: facts.repo,
          worktree: facts.worktree,
          branch: facts.branch,
          ...(!latest?.title && title ? { title } : {}),
        }))
        rows.push({
          task,
          status,
          area,
          line: withBlockers(
            `${statusLine(facts, status, title, before?.agent, {
              display: displayModel(before),
              match: before?.modelMatch,
            })}\t${await docAndPr(store, before)}`,
            before?.blockedBy,
          ),
        })
      }

      const areaIssues = (await loadAreas(cfg, store.home)).issues
      const migration = formatAreaIssues(areaIssues)
      const suffix = (edited ? `\n${edited}` : "") + (migration ? `\n\n${migration}` : "")
      const refreshed = await listTasks(store)
      const deps = await dependencyIndex(store, refreshed)
      const byId = new Map(refreshed.map(file => [file.task, file]))
      for (const row of rows) {
        const file = byId.get(row.task)
        if (file && await isOrphanTask(store, file))
          row.line += `\torphaned: no session, worktree, PR or report; clear with /chief-close ${row.task}`
        const pending = file && acceptanceBlock(file)
        if (pending) row.line += `\t${pending}`
        if (file?.reviewSkipped) row.line += `\treview skipped: ${file.reviewSkipped}`
        if (file?.reviewStale) row.line += "\tstale review: implementation changed or cannot be checked; repeat the stale review"
        if (file?.reviewStandards || file?.reviewSpec)
          row.line += `\tstandards=${file.reviewStandards ?? "pending"}\tspec=${file.reviewSpec ?? "pending"}`
        const edges = deps.describe(file)
        if (edges.length) row.line += `\tdependencies=${edges.map(e => `${e.id}:${e.state}`).join(",")}`
        if (edges.some(e => e.state === "missing")) row.line += ` ${missingAdvice}`
      }
      const ready = input.task ? [] : deps.readyIds()
      const readyLine = ready.length ? `\nReady: ${ready.join(", ")}` : ""
      const useAreas = rows.some((r) => r.area !== "-")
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
          content: `${STATUS_HEADER}\n${lines.join("\n")}\nUpdated ${tasksPath}/. Grouped by area; report decisions and blocked tasks first.${readyLine}${suffix}`,
        }
      }

      rows.sort((a, b) => (URGENCY[a.status] ?? 9) - (URGENCY[b.status] ?? 9) || a.task.localeCompare(b.task))
      return {
        content: `${STATUS_HEADER}\n${rows.map((r) => r.line).join("\n")}\nUpdated ${tasksPath}/. Report decisions and blocked tasks first.${readyLine}${suffix}`,
      }
    },
  }
}
