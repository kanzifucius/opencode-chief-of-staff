import { parseArgs, tokenise, usageOf, type ArgSpec, type ArgValues } from "../commands/args.ts"
import { resolveSession, resolveTask } from "../commands/resolve.ts"
import type { Store } from "../store/paths.ts"
import type { FormDef } from "../tools/forms.ts"
import { listCloseableTasks } from "../tools/close.ts"

export type Delivery = "steer" | "queue"

export type SubcommandInput = {
  sessionID: string
  delivery?: Delivery
  /** Validated, resolved arguments. A missing required id is left out and the handler asks. */
  args: ArgValues
}

export type Subcommand = {
  summary: string
  args: readonly ArgSpec[]
  /** `self`: the handler runs its own pick list when the id is missing. Otherwise a generic task pick list asks. */
  pick?: "self"
  run: (input: SubcommandInput) => Promise<string | void>
}

export const usageLine = (name: string, spec: Subcommand) => usageOf(name, spec.args)

export function subcommandHelp(specs: Record<string, Subcommand>) {
  return Object.entries(specs).map(([name, spec]) => `- \`${usageLine(name, spec)}\`: ${spec.summary}`)
}

export function chiefDescription(specs: Record<string, Subcommand>) {
  return `Chief of staff shortcuts. ${Object.entries(specs).map(([name, spec]) => `\`${usageLine(name, spec)}\` ${spec.summary}`).join(" ")} \`/chief-init\` and \`/chief-close\` also work on their own.`
}

export function unknownSubcommandReply(specs: Record<string, Subcommand>, given: string) {
  return [
    given ? `Unknown /chief subcommand \`${given}\`. Pick one of:` : "Unknown /chief subcommand (none given). Pick one of:",
    ...subcommandHelp(specs),
  ].join("\n")
}

type Dispatch = {
  specs: Record<string, Subcommand>
  store: Store | undefined
  say: (sessionID: string, text: string, delivery?: Delivery) => Promise<void>
  ask: (sessionID: string, form: FormDef) => Promise<Record<string, unknown> | undefined>
}

async function pickTask(store: Store, ask: Dispatch["ask"], sessionID: string, sub: string): Promise<string | undefined> {
  const open = await listCloseableTasks(store)
  if (!open.length) return undefined
  const answer = await ask(sessionID, {
    title: `Pick a task for /chief ${sub}`,
    fields: [{
      key: "task",
      type: "string",
      title: "Task",
      description: "Pick one open task (id, title, status).",
      default: open[0].id,
      options: open.map((task) => ({ value: task.id, label: `${task.id} — ${task.title}`, description: `status: ${task.status}` })),
    }],
  })
  const task = String(answer?.task ?? "").trim()
  return task || undefined
}

/** Parse once, validate, resolve ids, then run. A refused call never reaches the handler. */
export async function dispatchSubcommand(
  { specs, store, say, ask }: Dispatch,
  input: { sessionID: string; delivery?: Delivery; prompt?: { text?: string } },
) {
  const { sessionID, delivery } = input
  const tokens = tokenise(input.prompt?.text)
  const sub = (tokens[0] ?? "").toLowerCase()
  const spec = Object.hasOwn(specs, sub) ? specs[sub] : undefined
  if (!spec) {
    await say(sessionID, unknownSubcommandReply(specs, tokens[0] ?? ""), delivery)
    return
  }
  const parsed = parseArgs(sub, spec.args, tokens.slice(1))
  if (!parsed.ok) {
    await say(sessionID, parsed.error, delivery)
    return
  }
  const values = { ...parsed.values }
  if (store) {
    for (const arg of spec.args) {
      const given = values[arg.name]
      if (typeof given !== "string" || (arg.kind !== "task" && arg.kind !== "session")) continue
      const found = arg.kind === "task" ? await resolveTask(store, given, arg.source) : await resolveSession(store, given)
      if (!found.ok) {
        await say(sessionID, `${found.message}\nUsage: ${usageOf(sub, spec.args)}\nNothing ran.`, delivery)
        return
      }
      values[arg.name] = found.id
    }
    const gap = parsed.missing.find((arg) => arg.kind === "task")
    if (gap && spec.pick !== "self") {
      const usage = `Usage: ${usageOf(sub, spec.args)}`
      let chosen: string | undefined
      try {
        chosen = await pickTask(store, ask, sessionID, sub)
      } catch {
        chosen = undefined
      }
      if (!chosen) {
        await say(sessionID, usage, delivery)
        return
      }
      values[gap.name] = chosen
    }
  }
  const text = await spec.run({ sessionID, delivery, args: values })
  if (typeof text === "string") await say(sessionID, text, delivery)
}
