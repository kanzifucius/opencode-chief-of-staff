import { checkKinds, type Check } from "../policy/evidence.ts"
import type { Store } from "../store/paths.ts"
import { submitRun, type RunResult } from "../store/runs.ts"

const line = { type: "string", minLength: 1, pattern: "^[^\\r\\n]+$" }
const list = { type: "array", items: line }
const properties = {
  task: line, status: { type: "string", enum: ["done", "blocked", "needs-decision"] },
  summary: line, evidence: list, changedFiles: list, issues: list,
}

const checks = { type: "array", items: { type: "object", additionalProperties: false,
  required: ["kind", "name", "outcome"], properties: {
    kind: { type: "string", enum: checkKinds }, name: line, outcome: { type: "string", enum: ["passed", "failed"] },
  } } }

function reported(value: unknown): Check[] {
  if (!Array.isArray(value)) throw new Error("checks must be an array.")
  return value.map(item => {
    if (!item || !checkKinds.includes(item.kind) || !["passed", "failed"].includes(item.outcome) ||
      Object.keys(item).some(key => !checks.items.required.includes(key))) throw new Error("Invalid reported check.")
    return { kind: item.kind, name: text(item.name, "check name"), outcome: item.outcome }
  })
}

function text(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value))
    throw new Error(`${field} requires non-empty single-line text.`)
  return value.trim()
}

function entries(value: unknown, field: string) {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array.`)
  return value.map(item => text(item, field))
}

function section(title: string, items: string[]) {
  return `## ${title}\n\n${items.map(item => `- ${item}`).join("\n") || "None"}`
}

export function submitTool(store: Store) {
  return {
    name: "task_submit",
    options: { codemode: false },
    description: "Submit the final result for this delegated task once. Writes the Markdown report. Use empty lists where applicable. Review issues: mandatory | category | location | description (or advisory instead of mandatory).",
    input: { type: "object", properties: { ...properties, checks }, required: Object.keys(properties), additionalProperties: false },
    async execute(input: Record<string, unknown>, context?: { sessionID: string }) {
      if (!context?.sessionID) throw new Error("task_submit requires a session.")
      if (Object.keys(input).some(key => key !== "checks" && !Object.hasOwn(properties, key))) throw new Error("Unexpected task_submit field.")
      const task = text(input.task, "task")
      const { status } = input
      if (status !== "done" && status !== "blocked" && status !== "needs-decision") throw new Error("Invalid status.")
      const result: RunResult = {
        status, summary: text(input.summary, "summary"), evidence: entries(input.evidence, "evidence"),
        changedFiles: entries(input.changedFiles, "changedFiles"), issues: entries(input.issues, "issues"),
      }
      if (input.checks !== undefined) result.checks = reported(input.checks)
      const markdown = [`status: ${status}`, `# ${task}`, `Summary: ${result.summary}`, section("Evidence", result.evidence),
        ...(result.checks?.length ? [section("Reported checks", result.checks.map(c => `${c.kind}: ${c.name} — ${c.outcome}`))] : []),
        section("Changed files", result.changedFiles), section("Issues", result.issues)].join("\n\n") + "\n"
      return { content: await submitRun(store, context.sessionID, task, result, markdown) }
    },
  }
}
