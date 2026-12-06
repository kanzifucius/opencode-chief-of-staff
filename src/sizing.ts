import { stat } from "node:fs/promises"
import path from "node:path"
import type { Config } from "./config.ts"
import { exists, isTaskId, type Store } from "./state.ts"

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
      const before = await store.load<Size>("size", size.task)
      const same = before !== undefined && before.bytes === size.bytes && before.paths.join() === size.paths.join()
      if (!same) {
        await store.save("size", size.task, size)
        await store.record({ event: "size", task: size.task, load: size.load, gather: size.gather, tokens: size.tokens, files: size.files, repos: size.repos })
      }
      const rated = cfg.complexity ? await store.load<Rating>("complexity", size.task) : undefined
      const then = rated ? `worker "[impl/${rated.level}] ${size.task}"` : cfg.complexity ? `call task_complexity for ${size.task}` : "send the worker"
      const next = size.gather
        ? `Context load: heavy. Required next: scout "[${size.gather}] ${size.task}" to write state/context/${size.task}.md. Then ${then}.`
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
      const size = cfg.sizing ? await store.load<Size>("size", checked(input.task)) : (checked(input.task), undefined)
      const rating = await rate(cfg, store.home, input, size)
      const before = await store.load<Rating>("complexity", rating.task)
      const same = before !== undefined && ratingLine(before) === ratingLine(rating) && before.paths.join() === rating.paths.join()
      if (!same) {
        await store.save("complexity", rating.task, rating)
        await store.record({ event: "complexity", task: rating.task, level: rating.level, files: rating.files, dirs: rating.dirs, cause_known: rating.cause_known, design_choice: rating.design_choice })
      }
      const sized = !cfg.sizing || size !== undefined || (!cfg.lowNeedsSize && rating.level === "low")
      const next = sized
        ? `Next: worker "[impl/${rating.level}] ${rating.task}"${size?.gather ? `, once state/context/${rating.task}.md exists` : ""}${rating.level === "high" ? `. Then reviewer "[review] ${rating.task}"` : ""}.`
        : `Required next: a size record. Call task_size for ${rating.task}, or send scout "[size] ${rating.task}".`
      return { content: `${ratingLine(rating)}\n${next}\n${same ? "Already recorded" : "Recorded"}. Do not call task_complexity again with the same answers.` }
    },
  }
}
