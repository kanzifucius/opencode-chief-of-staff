import { readFile } from "node:fs/promises"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import {
  docFolderOf,
  findSessionDoc,
  applySection,
  replaceDocBody,
  saveSessionDoc,
  sectionOf,
  sessionDocFile,
  withDocLock,
  type DocRest,
  type SessionDoc,
} from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { formatSeams, parseSeamsInput, type Seams, type TaskFile } from "../store/tasks.ts"
import { markdownTasks, type TaskRepository } from "../store/task-repository.ts"

// The session spec is the session document, sessions/<key>/spec.md. spec_write fills Problem, Solution,
// Implementation decisions, Testing decisions and Out of scope in place and leaves Decisions, the task
// checklist and the front-matter session record alone. It does not read the repo and does not run git.
// The second task_open gate reads this one file.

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

export async function sessionSpecPath(store: Store, session: string) {
  return sessionDocFile(store, session)
}

export async function sessionSpecRef(store: Store, session: string) {
  return `${store.stateDir}/${await docFolderOf(store, session)}/spec.md`
}

function testingSection(text: string) {
  return sectionOf(text, "Testing decisions")
}

export function specHasSeam(text: string) {
  return testingSection(text)
    .split("\n")
    .some((line) => SEAM_LINE.test(line))
}

function boundToDoc(task: TaskFile, doc: SessionDoc) {
  if (!task.sessionKey) return false
  return (
    task.sessionKey === doc.session ||
    task.sessionKey === doc.slug ||
    doc.sessions.includes(task.sessionKey)
  )
}

export async function specGateRefusal(store: Store, doc: SessionDoc, repository: Pick<TaskRepository, "list"> = markdownTasks(store)): Promise<string | undefined> {
  const tasks = await repository.list()
  const bound = tasks.filter((task) => boundToDoc(task, doc))
  if (bound.length === 0) return undefined
  return specRefusal(store, doc)
}

// The spec must exist with a seam under Testing decisions. ticket_approve needs it before opening tickets.
export async function specRefusal(store: Store, doc: SessionDoc): Promise<string | undefined> {
  const path = await sessionSpecPath(store, doc.session)
  const text = await readFile(path, "utf8").catch(() => "")
  const ref = await sessionSpecRef(store, doc.session)
  if (!testingSection(text)) {
    return `Session ${doc.session} ${ref} has no spec yet. Call spec_write before opening a second task or approving tickets on this session.`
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

export function writeSessionSpec(store: Store, sessionID: string, ...rest: DocRest<typeof writeSessionSpecLocked>) {
  return withDocLock(store, sessionID, () => writeSessionSpecLocked(store, sessionID, ...rest))
}

async function writeSessionSpecLocked(store: Store, sessionID: string, input: SpecWriteInput, cfg?: Pick<Config, "grill">) {
  const doc = await findSessionDoc(store, sessionID)
  if (!doc) {
    throw new Error(`No session for ${sessionID}. Call session_start first, then spec_write.`)
  }
  if (doc.status === "closed") {
    throw new Error(`Session ${doc.session} is closed. Reopen it before spec_write.`)
  }
  if (cfg?.grill) {
    if (doc.grill !== "confirmed" && doc.grill !== "skipped") {
      throw new Error(
        `Session ${doc.session} is not grilled. Call session_decide with grill confirmed or skipped before spec_write.`,
      )
    }
  }
  const problem = required("problem", input.problem)
  const solution = required("solution", input.solution)
  const implementation = required("implementation", input.implementation)
  const testing = required("testing", input.testing)
  const outOfScope = required("outOfScope", input.outOfScope)
  const tasks = (await markdownTasks(store).list()).filter((task) => boundToDoc(task, doc))
  const seamLines = collectSeams(input.seams, tasks)
  if (seamLines.length === 0) {
    throw new Error(
      "spec_write needs at least one seam. Record seams on a task with task_open, or pass seams.",
    )
  }
  let body = doc.body
  body = applySection(body, "Problem", problem)
  body = applySection(body, "Solution", solution)
  body = applySection(body, "Implementation decisions", implementation)
  body = applySection(body, "Testing decisions", [...seamLines, "", testing].join("\n"))
  body = applySection(body, "Out of scope", outOfScope)
  await replaceDocBody(store, doc.session, body)
  await saveSessionDoc(store, { ...doc, body, problem, solution })
  return { session: doc.session, spec: await sessionSpecRef(store, doc.session) }
}

export function formatSpecWrite(result: { session: string; spec: string }) {
  return `Wrote spec ${result.spec} for session ${result.session}.`
}

export function specWriteTool(store: Store, cfg?: Pick<Config, "grill">) {
  return {
    name: "spec_write",
    description: renderTemplate("tools/spec.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        problem: { type: "string", description: renderTemplate("tools/spec-problem.md") },
        solution: { type: "string", description: renderTemplate("tools/spec-solution.md") },
        implementation: {
          type: "string",
          description: renderTemplate("tools/spec-implementation.md"),
        },
        testing: {
          type: "string",
          description: renderTemplate("tools/spec-testing.md"),
        },
        outOfScope: { type: "string", description: renderTemplate("tools/spec-out.md") },
        seams: {
          description: renderTemplate("tools/spec-seams.md"),
        },
        session: {
          type: "string",
          description: renderTemplate("tools/session.md"),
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
