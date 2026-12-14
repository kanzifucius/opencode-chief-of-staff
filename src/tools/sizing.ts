import { stat } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import { exists, isTaskId, type Store } from "../store/paths.ts"
import { axisCitationOk, reviewComplete, type ReviewAxis } from "../policy/review.ts"
import { isFindings, isStakes, loadTask, upsertTask, type Findings, type Stakes } from "../store/tasks.ts"

export type Size = {
  task: string
  files: number
  repos: number
  bytes: number
  tokens: number
  load: "light" | "heavy"
  gather?: "gather" | "gather/deep"
  paths: string[]
  at: string
}
export type Rubric = { task: string; files: string[]; cause_known: boolean; design_choice: boolean }
export type Rating = {
  task: string
  level: "low" | "normal" | "high"
  files: number
  dirs: number
  cause_known: boolean
  design_choice: boolean
  paths: string[]
  at: string
}

export const loadLine = (s: Size) => `Load: files=${s.files} repos=${s.repos} bytes=${s.bytes} approx_tokens=${s.tokens}`
const yesNo = (b: boolean) => (b ? "yes" : "no")
export const ratingLine = (r: Rating) =>
  `Complexity: ${r.level} (files=${r.files} dirs=${r.dirs} cause_known=${yesNo(r.cause_known)} design_choice=${yesNo(r.design_choice)})`

/** True when the chief should skip the worker and implement itself. */
export function isSimpleSelfImpl(
  cfg: Config,
  task: { complexity?: Rating; stakes?: Stakes } | undefined,
): boolean {
  if (!cfg.chiefSelfImpl || !cfg.complexity) return false
  return task?.complexity?.level === "low" && task?.stakes === "low"
}

/** Next-step line after size / complexity / stakes for an implementable task. */
export function implementNextLine(
  cfg: Config,
  task: string,
  level: "low" | "normal" | "high",
  stakes: Stakes | undefined,
): string {
  if (cfg.chiefSelfImpl && level === "low" && stakes === "low") {
    return `Next: implement yourself for ${task} (simple: complexity low, stakes low). Do not send a worker.`
  }
  if (cfg.chiefSelfImpl && level === "low" && stakes === undefined) {
    return `Next: call task_stakes for ${task}. If stakes are low, implement yourself (skip the worker); otherwise worker "[impl/low] ${task}".`
  }
  const review =
    level === "high" ? `. Then reviewer "[review] ${task}". Do not mark it done until that review has finished` : ""
  return `Next: worker "[impl/${level}] ${task}"${review}.`
}

// The repository a file belongs to: the nearest parent holding a .git entry (a directory, or a file in a worktree).
async function repoOf(file: string) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (await exists(path.join(dir, ".git"))) return dir
    if (dir === path.dirname(dir)) return "none"
  }
}

// Counts the reading load of a list of files: files, repositories, bytes and approximate tokens (bytes / 4).
export async function measure(cfg: Config, home: string, task: string, paths: string[]): Promise<Size> {
  const files = new Set<string>()
  const bad: string[] = []
  for (const given of paths) {
    const p = path.resolve(home, given)
    const info = await stat(p).catch(() => undefined)
    if (info?.isFile()) files.add(p)
    else bad.push(`${given} (${info ? "a directory: list its files" : "does not exist"})`)
  }
  if (bad.length) throw new Error(`Fix these paths and call task_size again: ${bad.join("; ")}`)
  if (files.size === 0) throw new Error("No files given. Pass the candidate files for the task.")
  let bytes = 0
  const repos = new Set<string>()
  for (const f of files) {
    bytes += (await stat(f)).size
    repos.add(await repoOf(f))
  }
  const tokens = Math.round(bytes / 4)
  const heavy = tokens > cfg.lightMaxTokens
  const deep = repos.size >= cfg.deepMinRepos
  return {
    task, files: files.size, repos: repos.size, bytes, tokens,
    load: heavy ? "heavy" : "light",
    gather: heavy ? (deep ? "gather/deep" : "gather") : undefined,
    paths: [...files].sort(), at: new Date().toISOString(),
  }
}

// Maps the rubric answers to a complexity level. Files that already exist must be in the task's size record, if it has one.
export async function rate(cfg: Config, home: string, rubric: Rubric, size: Size | undefined): Promise<Rating> {
  const paths = [...new Set(rubric.files.map((f) => path.resolve(home, f)))].sort()
  if (paths.length === 0) throw new Error("No files given. Pass the files you expect the change to edit or create.")
  const unsized: string[] = []
  for (const p of paths) if (size && !size.paths.includes(p) && (await exists(p))) unsized.push(p)
  if (unsized.length)
    throw new Error(`Not in the size record for ${rubric.task}: ${unsized.join(", ")}. Call task_size again with these added to the list, then rate again.`)
  const dirs = new Set(paths.map((p) => path.dirname(p))).size
  const high = !rubric.cause_known || rubric.design_choice || dirs >= cfg.highMinDirs
  return {
    task: rubric.task, level: high ? "high" : paths.length <= cfg.lowMaxFiles ? "low" : "normal",
    files: paths.length, dirs, cause_known: rubric.cause_known, design_choice: rubric.design_choice,
    paths, at: new Date().toISOString(),
  }
}

const taskId = { type: "string", description: "Task id, for example T-12" } as const
const checked = (task: string) => {
  if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
  return task
}

export function sizeTool(cfg: Config, store: Store) {
  return {
    name: "task_size",
    description:
      "Record the reading load of a task and get the routing decision for it. Pass the task id and the candidate files: every file the task might change or must be checked against, and the docs that define what it must do. Do not rule candidates out. Files only, not directories.",
    input: {
      type: "object",
      properties: { task: taskId, paths: { type: "array", items: { type: "string" }, description: "Absolute file paths" } },
      required: ["task", "paths"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; paths: string[] }
      const size = await measure(cfg, store.home, checked(input.task), input.paths)
      const before = (await loadTask(store, size.task))?.size
      const same = before !== undefined && before.bytes === size.bytes && before.paths.join() === size.paths.join()
      if (!same) await upsertTask(store, size.task, { size })
      const recorded = cfg.complexity ? await loadTask(store, size.task) : undefined
      const rated = recorded?.complexity
      const then = rated
        ? implementNextLine(cfg, size.task, rated.level, recorded?.stakes).replace(/^Next: /, "")
        : cfg.complexity
          ? `call task_complexity for ${size.task}`
          : "send the worker"
      const next = size.gather
        ? `Context load: heavy. Required next: scout "[${size.gather}] ${size.task}" replies with the paths it read, what it found, and what it ruled out. Then ${then}.`
        : `Context load: light. No gathering. Next: ${then}.`
      return { content: `${loadLine(size)}\n${next}\n${same ? "Already recorded" : "Recorded"}. Do not call task_size again for this list; report this result now.` }
    },
  }
}

export function complexityTool(cfg: Config, store: Store) {
  return {
    name: "task_complexity",
    description:
      "Record a task's complexity from factual answers and get the label to delegate it with. Answer from what you have read, not from how hard the task feels. If you cannot answer, find out first.",
    input: {
      type: "object",
      properties: {
        task: taskId,
        files: { type: "array", items: { type: "string" }, description: "Absolute paths of the files you expect the change to edit or create" },
        cause_known: { type: "boolean", description: "True if you can say what has to change in each of those files. False if the cause of the problem, or the place to change, is still unknown." },
        design_choice: { type: "boolean", description: "True only if the implementer must choose between approaches and neither the task nor the docs settle which." },
      },
      required: ["task", "files", "cause_known", "design_choice"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as Rubric
      const taskId = checked(input.task)
      const task = await loadTask(store, taskId)
      const size = cfg.sizing ? task?.size : undefined
      const rating = await rate(cfg, store.home, input, size)
      const before = task?.complexity
      const same = before !== undefined && ratingLine(before) === ratingLine(rating) && before.paths.join() === rating.paths.join()
      if (!same) await upsertTask(store, rating.task, { complexity: rating })
      const sized = !cfg.sizing || size !== undefined || (!cfg.lowNeedsSize && rating.level === "low")
      const next = sized
        ? implementNextLine(cfg, rating.task, rating.level, task?.stakes)
        : `Required next: a size record. Call task_size for ${rating.task}, or send scout "[size] ${rating.task}".`
      return { content: `${ratingLine(rating)}\n${next}\n${same ? "Already recorded" : "Recorded"}. Do not call task_complexity again with the same answers.` }
    },
  }
}

export const stakesLine = (stakes: Stakes) => `Stakes: ${stakes}`

// Records whether a mistake would be high-consequence (production, auth, payments, secrets, schema, irreversible).
export function stakesTool(cfg: Config, store: Store) {
  return {
    name: "task_stakes",
    description:
      "Record a task's stakes: low or high. High means a mistake is costly (production path, auth, payments, secrets, schema, or irreversible). Separate from size and complexity. A high-stakes task is refused on the cheap implement tier.",
    input: {
      type: "object",
      properties: {
        task: taskId,
        stakes: { type: "string", enum: ["low", "high"], description: "low when a mistake is cheap to reverse; high when it is not" },
      },
      required: ["task", "stakes"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; stakes: string }
      const task = checked(input.task)
      if (!isStakes(input.stakes)) throw new Error(`Stakes must be "low" or "high", not "${input.stakes}".`)
      const stakes: Stakes = input.stakes
      const before = (await loadTask(store, task))?.stakes
      const same = before === stakes
      if (!same) await upsertTask(store, task, { stakes })
      const recorded = await loadTask(store, task)
      const level = recorded?.complexity?.level
      let next: string
      if (stakes === "high") {
        next = `High stakes. An [impl/low] delegation will be raised off the cheap tier (at least mid).`
      } else if (cfg.chiefSelfImpl && level === "low") {
        next = `Low stakes and complexity low. Implement yourself for ${task}; do not send a worker.`
      } else if (level) {
        next = `Low stakes. ${implementNextLine(cfg, task, level, stakes)}`
      } else {
        next = `Low stakes. The implement tier follows complexity as usual.`
      }
      return { content: `${stakesLine(stakes)}\n${next}\n${same ? "Already recorded" : "Recorded"}.` }
    },
  }
}

export const findingsLine = (findings: Findings, citations?: string) =>
  `Findings: ${findings}${citations ? ` (${citations})` : ""}`

// Records confirmation of a reviewer or scout finding before escalate or repair.
export function findingsTool(cfg: Config, store: Store) {
  return {
    name: "task_findings",
    description: cfg.reviewAxes
      ? "Record whether review findings were confirmed. After both review axes finish, findings are pending. Call with confirmed and a citation (file:line plus the standard name, or the AC sentence), not-reproduced, or none when both axes had nothing to repair. Optional axis names standards or spec. Read the axis reports before calling."
      : "Record whether review or scout findings were confirmed. After a review finishes, findings are pending. Call with confirmed (and file:line citations), not-reproduced, or none (approve / nothing to repair) before [escalate] or a follow-up [impl/*].",
    input: {
      type: "object",
      properties: {
        task: taskId,
        findings: {
          type: "string",
          enum: ["confirmed", "not-reproduced", "none"],
          description: "confirmed if the finding holds; not-reproduced if it does not; none when the review approved or there is nothing to repair",
        },
        citations: {
          type: "string",
          description: "Required when confirmed: file:line references that were re-read or cheap-checked",
        },
        axis: {
          type: "string",
          enum: ["standards", "spec"],
          description: "Optional review axis when features.reviewAxes is on.",
        },
      },
      required: ["task", "findings"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; findings: string; citations?: string; axis?: string }
      const task = checked(input.task)
      if (!isFindings(input.findings) || input.findings === "pending")
        throw new Error(`Findings must be "confirmed", "not-reproduced" or "none", not "${input.findings}".`)
      const findings: Findings = input.findings
      const citations = input.citations?.trim()
      const axis = input.axis === "standards" || input.axis === "spec" ? (input.axis as ReviewAxis) : undefined
      if (input.axis && !axis) throw new Error(`axis must be "standards" or "spec", not "${input.axis}".`)
      if (findings === "confirmed" && !citations)
        throw new Error(`Confirmed findings need citations (file:line). Re-read the cited paths or run a cheap check, then call again.`)
      if (cfg.reviewAxes && findings === "confirmed" && citations && !axisCitationOk(citations, axis))
        throw new Error(
          `Confirmed findings need a citation: file:line plus the standard name, or the AC sentence. Re-read the axis report, then call again.`,
        )
      const before = await loadTask(store, task)
      if (
        cfg.reviewAxes &&
        !reviewComplete(before) &&
        (before?.findings === "pending" || before?.reviewStandards || before?.reviewSpec || before?.complexity?.level === "high")
      )
        throw new Error(
          `Review axes for ${task} are still open. Finish [review/standards] and [review/spec], then call task_findings.`,
        )
      const same = before?.findings === findings
      if (!same) await upsertTask(store, task, { findings })
      const next =
        findings === "confirmed"
          ? `Confirmed. You may [escalate] or send a repair [impl/*] for ${task}.`
          : findings === "not-reproduced"
            ? `Not reproduced. Do not escalate or repair from those findings.`
            : `No findings to repair. You may close the review path for ${task}.`
      const axisNote = axis ? ` Axis: ${axis}.` : ""
      return { content: `${findingsLine(findings, citations)}${axisNote}\n${next}\n${same ? "Already recorded" : "Recorded"}.` }
    },
  }
}
