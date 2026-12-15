import type { Config } from "../config/resolve.ts"

// Built-in write tools. Deleted from the model request for review/scout children (belt-and-braces).
// An axis reviewer keeps `write` so it can save the named report. The other tools stay off.
export const WRITE_TOOLS = ["write", "edit", "patch", "apply_patch", "multiedit"] as const

// Tool-result line budget scales with the reply cap so gather/read output stays usable.
export const TOOL_RESULT_LINE_FACTOR = 40

export type BriefHeadings = {
  goal?: string
  scope?: string
  doneWhen?: string
}

export type ContextMessage = {
  role?: string
  content?: unknown
}

export type ContextEvent = {
  sessionID: string
  agent: string
  system: Array<{ type: string; text?: string; [key: string]: unknown }>
  messages: ContextMessage[]
  tools: Record<string, unknown>
  options: Record<string, unknown>
}

// Pull Goal / Scope / Done when from a brief. Each value is the rest of that line (trimmed).
export function briefHeadings(text: string): BriefHeadings {
  const out: BriefHeadings = {}
  for (const line of text.split(/\r?\n/)) {
    const goal = /^Goal:\s*(.*)$/i.exec(line)
    if (goal && out.goal === undefined) {
      out.goal = goal[1].trim()
      continue
    }
    const scope = /^Scope:\s*(.*)$/i.exec(line)
    if (scope && out.scope === undefined) {
      out.scope = scope[1].trim()
      continue
    }
    const done = /^Done when:\s*(.*)$/i.exec(line)
    if (done && out.doneWhen === undefined) out.doneWhen = done[1].trim()
  }
  return out
}

export type HandoffNoteInput = {
  briefPath: string
  text?: string
  replyLines: number
  // When set, the path is a session brief and the child only sees this task's slice.
  taskId?: string
  source?: "session" | "legacy"
  ac?: string
  seams?: string
}

// A short system note for a bound child: brief path plus heading excerpts when present.
export function handoffNote(
  briefPathOrInput: string | HandoffNoteInput,
  text?: string,
  replyLines?: number,
): string {
  const input: HandoffNoteInput =
    typeof briefPathOrInput === "string"
      ? { briefPath: briefPathOrInput, text, replyLines: replyLines ?? 10 }
      : briefPathOrInput
  const lines =
    input.source === "session" && input.taskId
      ? [
          `Chief of staff hand-off. Session brief: ${input.briefPath}; Task: \`${input.taskId}\`. Read the session Goal/Scope and this task's acceptance criteria; do not assume sibling tasks.`,
        ]
      : [`Chief of staff hand-off. Brief: ${input.briefPath}. Read it first; it is the whole task.`]
  if (input.text) {
    const headings = briefHeadings(input.text)
    if (headings.goal) lines.push(`Goal: ${headings.goal}`)
    if (headings.scope) lines.push(`Scope: ${headings.scope}`)
    if (headings.doneWhen) lines.push(`Done when: ${headings.doneWhen}`)
  }
  if (input.ac) lines.push(`AC: ${input.ac}`)
  if (input.seams) lines.push(`Seams: ${input.seams}`)
  lines.push(
    `Reply in at most ${input.replyLines} lines. Longer assistant text and oversized tool results in this request are trimmed.`,
  )
  return lines.join("\n")
}

// Review and scout (and read-only labels) must not see write tools on the request.
// `keep` names tools an axis reviewer still needs. Anything else in WRITE_TOOLS is removed.
export function isReadOnlyLabel(label: string | undefined, agent: string): boolean {
  if (agent === "scout" || agent === "reviewer") return true
  const name = (label ?? "").trim()
  if (!name) return false
  if (name === "review" || name.startsWith("review/")) return true
  return /^(size|gather|lookup)(\/|$)/.test(name)
}

export function stripWriteTools(tools: Record<string, unknown> | undefined, keep: readonly string[] = []) {
  if (!tools) return
  const spared = new Set(keep)
  for (const name of WRITE_TOOLS) {
    if (!spared.has(name)) delete tools[name]
  }
}

export function trimLines(text: string, maxLines: number, reason: string): string {
  if (maxLines <= 0) return text
  const lines = text.split("\n")
  if (lines.length <= maxLines) return text
  return `${lines.slice(0, maxLines).join("\n")}\n… (${reason}; trimmed to ${maxLines} lines)`
}

function trimToolResultValue(value: unknown, maxLines: number): unknown {
  if (typeof value === "string") return trimLines(value, maxLines, "tool result")
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (part && typeof part === "object" && (part as { type?: string }).type === "text" && typeof (part as { text?: unknown }).text === "string") {
        return { ...part, text: trimLines((part as { text: string }).text, maxLines, "tool result") }
      }
      return part
    })
  }
  if (value && typeof value === "object") {
    try {
      const json = JSON.stringify(value)
      if (json.split("\n").length > maxLines || json.length > maxLines * 120) {
        return trimLines(json, maxLines, "tool result")
      }
    } catch {
      return value
    }
  }
  return value
}

function trimContentPart(part: unknown, maxLines: number, reason: string): unknown {
  if (!part || typeof part !== "object") return part
  const typed = part as { type?: string; text?: unknown; result?: { type?: string; value?: unknown } }
  if (typed.type === "text" && typeof typed.text === "string") {
    return { ...typed, text: trimLines(typed.text, maxLines, reason) }
  }
  if (typed.type === "tool-result" && typed.result) {
    const result = typed.result
    if (result.type === "text" || result.type === "json" || result.type === "error" || result.type === "content") {
      return {
        ...typed,
        result: { ...result, value: trimToolResultValue(result.value, maxLines) },
      }
    }
  }
  return part
}

// Cap prior assistant text and tool-result payloads in the outgoing request only.
export function trimMessages(messages: ContextMessage[] | undefined, replyLines: number) {
  if (!messages?.length || replyLines <= 0) return
  const toolLines = Math.max(replyLines * TOOL_RESULT_LINE_FACTOR, replyLines)
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    if (message.role === "assistant") {
      message.content = message.content.map((part) => trimContentPart(part, replyLines, "reply budget"))
      continue
    }
    if (message.role === "tool") {
      message.content = message.content.map((part) => trimContentPart(part, toolLines, "tool result"))
    }
  }
}

export function applyContextHandoff(
  event: ContextEvent,
  input: {
    cfg: Pick<Config, "briefs" | "replyLines">
    // Bound job for this session. Absent means only scout/reviewer write-tool stripping runs.
    bound?: boolean
    label?: string
    briefPath?: string
    briefText?: string
    taskId?: string
    source?: "session" | "legacy"
    ac?: string
    seams?: string
    // Axis report this reviewer may write. Absent means every write tool is removed.
    report?: string
  },
) {
  const { cfg, bound, label, briefPath, briefText, taskId, source, ac, seams, report } = input
  const readOnly = isReadOnlyLabel(label, event.agent)
  if (readOnly) stripWriteTools(event.tools, event.agent === "reviewer" && report ? ["write"] : [])
  // Brief injection and reply/tool trimming are for sessions this plugin bound to a task.
  if (!bound) return
  if (cfg.briefs && briefPath) {
    const note = handoffNote({
      briefPath,
      text: briefText,
      replyLines: cfg.replyLines,
      taskId,
      source,
      ac,
      seams,
    })
    event.system.push({ type: "text", text: note })
  }
  trimMessages(event.messages, cfg.replyLines)
}
