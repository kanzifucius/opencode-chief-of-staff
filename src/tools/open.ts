import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { DONE_WHEN_ACCEPTED_FORMAT, doneWhenFromChecks } from "../policy/doc.ts"
import { areaPointerForRepo } from "./areas.ts"
import type { Store } from "../store/paths.ts"
import { parseSeamsInput } from "../store/tasks.ts"
import { openTask, type OpenInput, type OpenResult } from "../application/open.ts"
export * from "../application/open.ts"

function readKind(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined
  const kind = String(raw).trim()
  if (!kind) return undefined
  if (kind !== "bug") throw new Error(`task_open kind must be bug when set. Got ${kind}.`)
  return kind
}

export type OpenContext = {
  sessionID?: string
}

export function formatOpen(result: OpenResult, stateDir = ".chief") {
  return `Opened ${result.task} on session ${result.sessionKey}. Title: ${result.title}. Checklist regenerated in ${stateDir}/sessions/${result.sessionKey}/spec.md from task records. Use this id for the worktree and every later tool. Do not rename it.`
}

export function openTool(store: Store, cfg?: Pick<Config, "grill" | "sessions" | "spec"> & Partial<Config>) {
  const grillGate = Boolean(cfg?.grill && cfg.sessions)
  const specGate = Boolean(cfg?.spec && cfg.sessions)
  return {
    name: "task_open",
    description:
      renderTemplate("tools/open.md", { stateDir: store.stateDir })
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
        repo: {
          type: "string",
          description: renderTemplate("tools/open-repo.md"),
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
          description: renderTemplate("tools/open-stakes.md"),
        },
      },
      required: ["title", "ac"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: OpenContext) => {
      const input = raw as Partial<OpenInput>
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      let doneWhen = input.doneWhen !== undefined ? String(input.doneWhen) : ""
      const repo = (input as { repo?: unknown }).repo !== undefined ? String((input as { repo?: unknown }).repo).trim() : ""
      // An explicit doneWhen always wins. Only a missing one falls back to the repo's area checks.
      if (!doneWhen.trim() && repo && cfg?.areaRoot) {
        const found = await areaPointerForRepo(cfg as Config, store.home, repo).catch(() => undefined)
        doneWhen = doneWhenFromChecks(found?.pointer.checks) ?? ""
      }
      const result = await openTask(store, {
        title: String(input.title ?? ""),
        workItem: input.workItem !== undefined ? String(input.workItem) : undefined,
        task: input.task !== undefined ? String(input.task) : undefined,
        session: fromInput || fromContext || undefined,
        doneWhen,
        ac: input.ac !== undefined ? String(input.ac) : "",
        blockedBy: input.blockedBy,
        seams: parseSeamsInput((input as { seams?: unknown }).seams),
        kind: readKind((input as { kind?: unknown }).kind),
      }, { grill: grillGate, spec: specGate })
      return { content: formatOpen(result, store.stateDir) }
    },
  }
}
