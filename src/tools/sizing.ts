import { completionBlock } from "../policy/completion.ts"
import { mandatoryBlock } from "../policy/finish.ts"
import { stat } from "node:fs/promises"
import path from "node:path"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { exists, isTaskId, type Store } from "../store/paths.ts"
import { axisCitationOk, reviewComplete, reviewSettled, type ReviewAxis } from "../policy/review.ts"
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

/** Next-step line after size / complexity / stakes for an implementable task. */
export function implementNextLine(
  _cfg: Config,
  task: string,
  level: "low" | "normal" | "high",
  stakes: Stakes | undefined,
): string {
  if (level === "low" && stakes === undefined) {
    return `Next: call task_stakes for ${task}. Then worker "[impl] ${task}".`
  }
  const review =
    level === "high" ? `. Then reviewer "[review] ${task}". Do not mark it done until that review has finished` : ""
  return `Next: worker "[impl] ${task}"${review}.`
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

const taskId = { type: "string", description: renderTemplate("tools/task-id.md") } as const
const checked = (task: string) => {
  if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
  return task
}

export function sizeTool(cfg: Config, store: Store) {
  return {
    name: "task_size",
    description: renderTemplate("tools/size.md"),
    input: {
      type: "object",
      properties: { task: taskId, paths: { type: "array", items: { type: "string" }, description: renderTemplate("tools/size-paths.md") } },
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
    description: renderTemplate("tools/complexity.md"),
    input: {
      type: "object",
      properties: {
        task: taskId,
        files: { type: "array", items: { type: "string" }, description: renderTemplate("tools/complexity-files.md") },
        cause_known: { type: "boolean", description: renderTemplate("tools/complexity-cause.md") },
        design_choice: { type: "boolean", description: renderTemplate("tools/complexity-choice.md") },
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
    description: renderTemplate("tools/stakes.md"),
    input: {
      type: "object",
      properties: {
        task: taskId,
        stakes: { type: "string", enum: ["low", "high"], description: renderTemplate("tools/stakes-value.md") },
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
        next = `High stakes. Stakes do not choose the model. Send worker "[impl] ${task}".`
      } else if (level) {
        next = `Low stakes. ${implementNextLine(cfg, task, level, stakes)}`
      } else {
        next = `Low stakes. Send worker "[impl] ${task}" after the size and complexity notes.`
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
    description: renderTemplate(cfg.reviewAxes ? "tools/findings-axes.md" : "tools/findings.md"),
    input: {
      type: "object",
      properties: {
        task: taskId,
        findingId: { type: "string", description: "Resolve one issue. Supply only task to list IDs." },
        resolution: { type: "string", enum: ["fixed", "exception"] },
        reason: { type: "string", description: "Required for an exception." },
        findings: {
          type: "string",
          enum: ["confirmed", "not-reproduced", "none"],
          description: renderTemplate("tools/findings-value.md"),
        },
        citations: {
          type: "string",
          description: renderTemplate("tools/findings-citations.md"),
        },
        axis: {
          type: "string",
          enum: ["standards", "spec"],
          description: renderTemplate("tools/findings-axis.md"),
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task: string; findingId?: string; resolution?: string; reason?: string; findings: string; citations?: string; axis?: string }
      const task = checked(input.task)
      const { findingId, resolution } = input
      if (findingId !== undefined || resolution !== undefined || input.reason !== undefined) {
        if (!findingId || (resolution !== "fixed" && resolution !== "exception") || input.findings !== undefined)
          throw new Error("Supply findingId and resolution separately from aggregate findings.")
        const reason = input.reason?.trim()
        if (resolution === "exception" && !reason) throw new Error("An exception requires a reason.")
        const saved = await upsertTask(store, task, current => {
          if (current?.reviewStale) throw new Error("Repeat the stale review before task_findings.")
          if (!current?.reviewFindings?.some(item => item.id === findingId)) throw new Error(`Unknown finding: ${findingId}`)
          const reviewFindings = current.reviewFindings.map(item => item.id === findingId ? { ...item, resolution, reason } as const : item)
          const finished = reviewComplete(current) && current.status === "in-review" && current.execution === "done" && !mandatoryBlock({ reviewFindings }) && !completionBlock(current, cfg.completionRequirements)
          return { reviewFindings, ...(finished ? { status: "done" as const } : {}) }
        })
        return { content: JSON.stringify(saved.reviewFindings) }
      }
      if (input.findings === undefined) return { content: JSON.stringify((await loadTask(store, task))?.reviewFindings ?? []) }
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
      if (before?.reviewStale) throw new Error(`Stale review for ${task}. Implementation changed or cannot be checked. Repeat the stale review before task_findings.`)
      if (
        cfg.reviewAxes &&
        !reviewSettled(before) &&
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
