import { execFile } from "node:child_process"
import { promisify } from "node:util"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { resolveTaskDoc } from "../store/sessions.ts"
import { exists, isTaskId, type Store } from "../store/paths.ts"
import { loadTask, upsertTask, type TaskFile } from "../store/tasks.ts"
import { implementationRevision } from "../store/revision.ts"

const run = promisify(execFile)

export type VerifyStatus = "pass" | "fail"

// A command that exits 0 can still have skipped the suite. Those phrases are the runner saying it ran nothing.
const NO_CHECKS =
  /\bnothing to run\b|\bno unit-test-relevant changes\b|\bno tests? (?:found|to run|were run|ran)\b|\bran no (?:tests|checks)\b|\bno checks? (?:ran|were run|to run)\b/i

export function ranNoChecks(output: string) {
  return NO_CHECKS.test(output)
}

export type VerifyRun = {
  status: VerifyStatus
  commands: { command: string; code: number; output: string }[]
  at: string
  reused?: boolean
}

export type StoredVerify = { status?: string; at?: string; revision?: string; commands?: { command: string }[] }

export function storedVerify(detail?: string): StoredVerify {
  try {
    const parsed = detail ? JSON.parse(detail) : undefined
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

// The worktree state a verify ran against, or undefined when git cannot say.
export async function worktreeRevision(store: Store, cwd: string) {
  return implementationRevision(store, cwd).catch(() => undefined)
}

// A stored pass whose worktree and commands are unchanged; undefined means run again.
function reusable(record: TaskFile | undefined, commands: string[], revision: string | undefined) {
  if (!revision || record?.verify !== "pass") return undefined
  const saved = storedVerify(record.verifyDetail)
  if (saved.status !== "pass" || saved.revision !== revision || !saved.at) return undefined
  const ran = (saved.commands ?? []).map((item) => item.command)
  if (ran.length !== commands.length || ran.some((command, i) => command !== commands[i])) return undefined
  return saved.at
}

const OUTPUT_CAP = 4_000

function truncate(text: string) {
  const cleaned = text.replace(/\u0000/g, "").trim()
  if (cleaned.length <= OUTPUT_CAP) return cleaned
  return `${cleaned.slice(0, OUTPUT_CAP)}\n…(truncated)`
}

// Pull runnable checks from the Done when: line: backtick commands first, else split on ; / && / and.
export function commandsFromDoneWhen(doc: string): string[] {
  const line = /^Done when:[ \t]*(.+)$/im.exec(doc)?.[1]?.trim()
  if (!line) return []
  const ticks = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim()).filter(Boolean)
  if (ticks.length) return [...new Set(ticks)]
  const parts = line
    .split(/\s*(?:&&|;|\band\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)
  return parts.length ? [...new Set(parts)] : [line]
}

async function shell(command: string, cwd: string, timeoutMs: number) {
  try {
    const result = await run(command, {
      cwd,
      shell: true,
      timeout: timeoutMs,
      maxBuffer: 256_000,
      env: process.env,
    })
    return { code: 0, output: truncate(`${result.stdout ?? ""}${result.stderr ?? ""}`) }
  } catch (error) {
    const err = error as { code?: number | string; killed?: boolean; stdout?: string; stderr?: string; message?: string }
    const code = typeof err.code === "number" ? err.code : err.killed ? 124 : 1
    const output = truncate(`${err.stdout ?? ""}${err.stderr ?? ""}${err.message ? `\n${err.message}` : ""}`)
    return { code, output }
  }
}

export async function runVerify(
  cfg: Pick<Config, "verifyTimeoutMs">,
  store: Store,
  task: string,
  options: { fresh?: boolean } = {},
): Promise<VerifyRun> {
  if (!isTaskId(task)) throw new Error(`"${task}" is not a task id.`)
  const record = await loadTask(store, task)
  const resolved = await resolveTaskDoc(store, task, record?.sessionKey)
  if (!resolved) {
    throw new Error(`No session for ${task}. Set doneWhen on the task (task_open / task record).`)
  }
  const commands = commandsFromDoneWhen(resolved.text)
  if (commands.length === 0)
    throw new Error(
      `The task record / session checklist for ${task} has no runnable Done when: checks. Add backtick commands or a command line (for example \`npm test\`).`,
    )
  const cwd = record?.worktree
  if (!cwd || !(await exists(cwd)))
    throw new Error(
      `No worktree on disk for ${task}. Call task_worktree first so verify can run Done when: in the task tree.`,
    )
  if (!options.fresh) {
    const at = reusable(record, commands, await worktreeRevision(store, cwd))
    if (at) return { status: "pass", commands: commands.map((command) => ({ command, code: 0, output: "" })), at, reused: true }
  }
  const timeoutMs = Math.max(1_000, cfg.verifyTimeoutMs || 120_000)
  const results: VerifyRun["commands"] = []
  for (const command of commands) {
    results.push({ command, ...(await shell(command, cwd, timeoutMs)) })
  }
  const skipped = results.find((item) => item.code === 0 && ranNoChecks(item.output))
  if (skipped)
    throw new Error(
      `${skipped.command} exited 0 but reported that it ran no checks. task_verify does not record a pass until a check actually runs.`,
    )
  const status: VerifyStatus = results.every((item) => item.code === 0) ? "pass" : "fail"
  const runAt = new Date().toISOString()
  const revision = await worktreeRevision(store, cwd)
  await upsertTask(store, task, {
    verify: status,
    // A new verify result is unread by the router until the next implement or escalate advances once.
    profileAdvanced: false,
    verifyDetail: JSON.stringify({
      status,
      at: runAt,
      revision,
      commands: results.map((item) => ({ command: item.command, code: item.code })),
    }),
  })
  return { status, commands: results, at: runAt }
}

export function formatVerify(result: VerifyRun) {
  if (result.reused)
    return `Verify: pass (reused from ${result.at}; worktree unchanged since). Call task_verify with fresh: true to re-run the checks.\nDone when: checks passed. You may close when review and findings are clear.`
  const lines = [
    `Verify: ${result.status} (${result.commands.length} check${result.commands.length === 1 ? "" : "s"}).`,
    ...result.commands.map((item) => {
      const out = item.output ? `\n${item.output}` : ""
      return `- exit ${item.code}: ${item.command}${out}`
    }),
    result.status === "pass"
      ? "Done when: checks passed. You may close when review and findings are clear."
      : "Done when: checks failed. Fix the worktree, then call task_verify again.",
  ]
  return lines.join("\n")
}

export function verifyTool(cfg: Config, store: Store) {
  return {
    name: "task_verify",
    description: renderTemplate("tools/verify.md"),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/verify-task.md") },
        fresh: { type: "boolean", description: renderTemplate("tools/verify-fresh.md") },
      },
      required: ["task"],
      additionalProperties: false,
    },
    options: { codemode: false },
    async execute(input: { task?: unknown; fresh?: unknown }) {
      const task = String(input.task ?? "").trim()
      const result = await runVerify(cfg, store, task, { fresh: input.fresh === true })
      return { content: formatVerify(result) + renderTemplate("stages/review.md") }
    },
  }
}
