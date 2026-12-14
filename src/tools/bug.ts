import { resolveTaskBrief } from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { renderTemplate } from "../templates.ts"
import { loadTask, upsertTask, type TaskFile } from "../store/tasks.ts"
import { stripDoneWhenPrefix } from "../policy/brief.ts"
import { commandsFromDoneWhen } from "./verify.ts"

// Commands named by this task's Done when line. Task record first, then the resolved brief.
export async function doneWhenCommands(store: Store, task: TaskFile): Promise<string[]> {
  if (task.doneWhen?.trim()) return commandsFromDoneWhen(`Done when: ${stripDoneWhenPrefix(task.doneWhen)}`)
  const resolved = await resolveTaskBrief(store, task.task, task.briefSession)
  return resolved ? commandsFromDoneWhen(resolved.text) : []
}

// A bug is reproduced when verify recorded fail, or the chief stored one of those commands.
export async function bugReproduced(store: Store, task: TaskFile): Promise<boolean> {
  if (task.verify === "fail") return true
  const command = task.bugLoop?.trim()
  if (!command) return false
  return (await doneWhenCommands(store, task)).includes(command)
}

function oneLine(raw: unknown): string {
  const text = String(raw ?? "").trim()
  if (!text) throw new Error("task_bug_loop needs the command that failed.")
  if (/\r|\n/.test(text)) throw new Error("task_bug_loop command must be one line.")
  return text
}

// Records that the chief already ran one Done when command and it failed.
// The gate trusts this mark the same way it trusts a complexity rating.
export function bugLoopTool(store: Store) {
  return {
    name: "task_bug_loop",
    description: renderTemplate("tools/bug.md", { stateDir: store.stateDir }),
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: renderTemplate("tools/bug-task.md") },
        command: {
          type: "string",
          description: renderTemplate("tools/bug-command.md"),
        },
      },
      required: ["task", "command"],
      additionalProperties: false,
    },
    options: { codemode: false },
    execute: async (raw: unknown) => {
      const input = raw as { task?: unknown; command?: unknown }
      const task = String(input.task ?? "").trim()
      const existing = await loadTask(store, task)
      if (!existing) throw new Error(`No task record for ${task}. Call task_open first.`)
      const command = oneLine(input.command)
      const commands = await doneWhenCommands(store, existing)
      if (!commands.includes(command)) {
        throw new Error(
          `${command} is not a Done when command for ${task}. Pass one of: ${commands.join(", ") || "(none)"}.`,
        )
      }
      await upsertTask(store, task, { bugLoop: command })
      return { content: `Recorded bug loop for ${task}: ${command}` }
    },
  }
}
