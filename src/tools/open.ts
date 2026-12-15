import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { DONE_WHEN_ACCEPTED_FORMAT } from "../policy/brief.ts"
import type { Store } from "../store/paths.ts"
import { loadTask, parseSeamsInput, seamsEmpty, upsertTask } from "../store/tasks.ts"
import { openTask, type OpenInput, type OpenResult } from "../application/open.ts"
export * from "../application/open.ts"

function readKind(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined
  const kind = String(raw).trim()
  if (!kind) return undefined
  if (kind !== "bug") throw new Error(`task_open kind must be bug when set. Got ${kind}.`)
  return kind
}

function readStakes(raw: unknown): "low" | "high" | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined
  const value = String(raw).trim()
  if (value !== "low" && value !== "high") throw new Error(`task_open stakes must be low or high when set. Got ${value}.`)
  return value
}

export type OpenContext = {
  sessionID?: string
}

export function formatOpen(result: OpenResult, stateDir = ".chief") {
  if (result.briefSession) {
    return `Opened ${result.task} on session brief ${result.briefSession}. Title: ${result.title}. Checklist regenerated in ${stateDir}/sessions/${result.briefSession}/brief.md from task records. Use this id for the worktree and every later tool. Do not rename it.`
  }
  return `Opened ${result.task}. Title: ${result.title}. Call brief_ensure for this chief session, then task_open again with the session so the checklist is regenerated — do not write a legacy brief file. Use this id for the worktree and every later tool. Do not rename it.`
}

export function openTool(store: Store, cfg?: Pick<Config, "grill" | "briefs" | "spec" | "bugLoop">) {
  const grillGate = Boolean(cfg?.grill && cfg.briefs)
  const specGate = Boolean(cfg?.spec && cfg.briefs)
  return {
    name: "task_open",
    description:
      renderTemplate("tools/open.md", { stateDir: store.stateDir })
      + (cfg?.bugLoop ? renderTemplate("tools/open-bug.md") : "")
      + renderTemplate("tools/open-bind.md")
      + (grillGate ? renderTemplate("tools/open-grill.md") : "")
      + (specGate ? renderTemplate("tools/open-spec.md") : "")
      + renderTemplate("tools/open-end.md"),
    input: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: renderTemplate("tools/open-title.md"),
        },
        workItem: {
          type: "string",
          description: renderTemplate("tools/open-work-item.md"),
        },
        task: {
          type: "string",
          description: renderTemplate("tools/open-task.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/open-session.md"),
        },
        doneWhen: {
          type: "string",
          description: renderTemplate("tools/open-done-when.md", { doneWhen: DONE_WHEN_ACCEPTED_FORMAT }),
        },
        ac: {
          type: "string",
          description: renderTemplate("tools/open-ac.md"),
        },
        blockedBy: {
          type: "array",
          items: { type: "string" },
          description: renderTemplate("tools/open-blocked-by.md"),
        },
        seams: {
          description: renderTemplate("tools/open-seams.md"),
        },
        kind: {
          type: "string",
          description: renderTemplate("tools/open-kind.md"),
        },
        stakes: {
          type: "string",
          enum: ["low", "high"],
          description: renderTemplate("tools/open-stakes.md"),
        },
      },
      required: ["title", "doneWhen", "ac"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: OpenContext) => {
      const input = raw as Partial<OpenInput>
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const result = await openTask(store, {
        title: String(input.title ?? ""),
        workItem: input.workItem !== undefined ? String(input.workItem) : undefined,
        task: input.task !== undefined ? String(input.task) : undefined,
        session: fromInput || fromContext || undefined,
        doneWhen: input.doneWhen !== undefined ? String(input.doneWhen) : "",
        ac: input.ac !== undefined ? String(input.ac) : "",
        blockedBy: input.blockedBy,
        seams: parseSeamsInput((input as { seams?: unknown }).seams),
        kind: readKind((input as { kind?: unknown }).kind),
        stakes: readStakes((input as { stakes?: unknown }).stakes),
      }, { grill: grillGate, spec: specGate })
      return { content: formatOpen(result, store.stateDir) }
    },
  }
}

export function seamsTool(store: Store) {
  return {
    name: "task_seams",
    description: renderTemplate("tools/seams.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/seams-task.md") },
        seams: {
          description: renderTemplate("tools/seams-value.md"),
        },
      },
      required: ["task", "seams"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task?: unknown; seams?: unknown }
      const task = String(input.task ?? "").trim()
      const existing = await loadTask(store, task)
      if (!existing) throw new Error(`No task record for ${task}. Call task_open first.`)
      const seams = parseSeamsInput(input.seams)
      if (!seams || seamsEmpty(seams)) throw new Error("task_seams needs at least one seam.")
      await upsertTask(store, task, { seams })
      return { content: `Recorded seams for ${task}.` }
    },
  }
}
