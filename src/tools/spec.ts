import { readFile, mkdir, writeFile } from "node:fs/promises"
import type { Config } from "../config/resolve.ts"
import {
  findSessionBrief,
  renderDecisionLine,
  saveSessionBrief,
  type SessionBrief,
} from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { formatSeams, listTasks, parseSeamsInput, type Seams, type TaskFile } from "../store/tasks.ts"

// Session spec at sessions/<key>.spec.md. spec_write synthesises it from the caller and the brief.
// It does not read the repo and does not run git. The second task_open gate reads this one file.

export type SpecWriteInput = {
  problem: string
  solution: string
  implementation: string
  testing: string
  outOfScope: string
  seams?: Seams
  session?: string
}

type SpecContext = { sessionID?: string }

const SEAM_LINE = /^\s*(?:Seam|Seams):\s+\S/

export function sessionSpecPath(store: Store, session: string) {
  return store.file("sessions", `${session}.spec.md`)
}

export function sessionSpecRef(store: Store, session: string) {
  return `${store.stateDir}/sessions/${session}.spec.md`
}

function testingSection(text: string) {
  const start = /^##\s+Testing decisions\s*$/im.exec(text)
  if (!start || start.index === undefined) return ""
  const after = text.slice(start.index + start[0].length)
  const next = /^##\s+/m.exec(after)
  return next ? after.slice(0, next.index) : after
}

export function specHasSeam(text: string) {
  return testingSection(text)
    .split("\n")
    .some((line) => SEAM_LINE.test(line))
}

function boundToBrief(task: TaskFile, brief: SessionBrief) {
  if (!task.briefSession) return false
  return (
    task.briefSession === brief.session ||
    task.briefSession === brief.slug ||
    brief.sessions.includes(task.briefSession)
  )
}

export async function specGateRefusal(store: Store, brief: SessionBrief): Promise<string | undefined> {
  const tasks = await listTasks(store)
  const bound = tasks.filter((task) => boundToBrief(task, brief))
  if (bound.length === 0) return undefined
  const path = sessionSpecPath(store, brief.session)
  const text = await readFile(path, "utf8").catch(() => undefined)
  const ref = sessionSpecRef(store, brief.session)
  if (text === undefined) {
    return `Session brief ${brief.session} already has a task. Missing spec ${ref}. Call spec_write before opening another task on this brief.`
  }
  if (!specHasSeam(text)) {
    return `Spec ${ref} has no seam in Testing decisions. Call spec_write again and list at least one seam.`
  }
  return undefined
}

function required(name: string, value: string) {
  const text = value.trim()
  if (!text) throw new Error(`spec_write requires ${name}.`)
  return text
}

function collectSeams(input: Seams | undefined, tasks: TaskFile[]) {
  const lines: string[] = []
  const seen = new Set<string>()
  const add = (seams: Seams | undefined) => {
    const text = formatSeams(seams)
    if (!text || seen.has(text)) return
    seen.add(text)
    lines.push(`Seam: ${text}`)
  }
  add(input)
  for (const task of tasks) add(task.seams)
  return lines
}

function renderSpec(brief: SessionBrief, input: SpecWriteInput, seamLines: string[]) {
  const decisions = brief.decisions.length
    ? brief.decisions.map(renderDecisionLine)
    : ["No decisions recorded on the brief."]
  return [
    `# Spec for ${brief.title}`,
    "",
    "## Problem",
    input.problem,
    "",
    "## Solution",
    input.solution,
    "",
    "## Implementation decisions",
    ...decisions,
    "",
    input.implementation,
    "",
    "## Testing decisions",
    ...seamLines,
    "",
    input.testing,
    "",
    "## Out of scope",
    input.outOfScope,
    "",
  ].join("\n")
}

export async function writeSessionSpec(store: Store, sessionID: string, input: SpecWriteInput, cfg?: Pick<Config, "grill">) {
  const brief = await findSessionBrief(store, sessionID)
  if (!brief) {
    throw new Error(`No session brief for ${sessionID}. Call brief_ensure (or brief_resume) first, then spec_write.`)
  }
  if (brief.status === "closed") {
    throw new Error(`Session brief ${brief.session} is closed. Reopen it before spec_write.`)
  }
  if (cfg?.grill) {
    if (brief.grill !== "confirmed" && brief.grill !== "skipped") {
      throw new Error(
        `Session brief ${brief.session} is not grilled. Call brief_grill with confirmed or skipped before spec_write.`,
      )
    }
  }
  const problem = required("problem", input.problem)
  const solution = required("solution", input.solution)
  const implementation = required("implementation", input.implementation)
  const testing = required("testing", input.testing)
  const outOfScope = required("outOfScope", input.outOfScope)
  const tasks = (await listTasks(store)).filter((task) => boundToBrief(task, brief))
  const seamLines = collectSeams(input.seams, tasks)
  if (seamLines.length === 0) {
    throw new Error(
      "spec_write needs at least one seam. Record seams on a task with task_seams or task_open, or pass seams.",
    )
  }
  const text = renderSpec(brief, { ...input, problem, solution, implementation, testing, outOfScope }, seamLines)
  await mkdir(store.file("sessions"), { recursive: true })
  await writeFile(sessionSpecPath(store, brief.session), text)
  const spec = sessionSpecRef(store, brief.session)
  await saveSessionBrief(store, { ...brief, spec })
  return { session: brief.session, spec }
}

export function formatSpecWrite(result: { session: string; spec: string }) {
  return `Wrote spec ${result.spec} for session brief ${result.session}. Brief now has Spec: ${result.spec}.`
}

export function specWriteTool(store: Store, cfg?: Pick<Config, "grill">) {
  return {
    name: "spec_write",
    description: `Write the session spec at ${store.stateDir}/sessions/<key>.spec.md. Sections: Problem, Solution, Implementation decisions, Testing decisions, Out of scope. Quotes decisions already on the brief and seams already on tasks bound to that brief. Pass seams when no task has them yet. Does not read the repo. Does not run git. Writes Spec: <path> on the brief. A second task_open on that brief needs this file and at least one seam in Testing decisions.`,
    input: {
      type: "object",
      properties: {
        problem: { type: "string", description: "What is wrong, or what the session must achieve." },
        solution: { type: "string", description: "The agreed approach. Do not invent file paths." },
        implementation: {
          type: "string",
          description: "Implementation notes that are not already on the brief as decisions.",
        },
        testing: {
          type: "string",
          description: "How the session will be checked. Seams already on the brief's tasks are quoted above this text.",
        },
        outOfScope: { type: "string", description: "What this session will not change." },
        seams: {
          description: "Optional seam string, or a list of { name, catches, misses }, when tasks have none yet.",
        },
        session: {
          type: "string",
          description: "Optional chief OpenCode session id. Prefer omitting so the calling session is used.",
        },
      },
      required: ["problem", "solution", "implementation", "testing", "outOfScope"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown, context?: SpecContext) => {
      const input = (raw ?? {}) as Partial<SpecWriteInput> & { seams?: unknown }
      const fromInput = input.session !== undefined ? String(input.session).trim() : ""
      const fromContext = context?.sessionID?.trim() ?? ""
      const sessionID = fromInput || fromContext
      if (!sessionID) {
        throw new Error(
          "No OpenCode session id is available. Call spec_write from the chief session, or pass session explicitly.",
        )
      }
      const result = await writeSessionSpec(
        store,
        sessionID,
        {
          problem: String(input.problem ?? ""),
          solution: String(input.solution ?? ""),
          implementation: String(input.implementation ?? ""),
          testing: String(input.testing ?? ""),
          outOfScope: String(input.outOfScope ?? ""),
          seams: parseSeamsInput(input.seams),
          session: sessionID,
        },
        cfg,
      )
      return { content: formatSpecWrite(result) }
    },
  }
}
