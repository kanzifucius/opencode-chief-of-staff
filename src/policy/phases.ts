import { renderTemplate } from "../templates.ts"
// Optional ## Phases lists in a brief. When more than one item is still open, an [impl/*]
// must name one phase so each child session owns a single slice of the work.

export type Phase = {
  // 1-based position in the list as written in the brief.
  index: number
  name: string
  open: boolean
}

const HEADING = /^##\s+Phases\s*$/im
const ITEM =
  /^(?:[-*+]\s+(?:\[([ xX])\]\s+)?|\d+[.)]\s+)(.+?)\s*$/

// Items under ## Phases until the next ## heading. Undefined when the heading is absent.
export function phasesOf(brief: string): Phase[] | undefined {
  const start = HEADING.exec(brief)
  if (!start || start.index === undefined) return undefined
  const after = brief.slice(start.index + start[0].length)
  const end = /^##\s+/m.exec(after)
  const body = (end ? after.slice(0, end.index) : after).trimEnd()
  const phases: Phase[] = []
  for (const line of body.split("\n")) {
    const match = ITEM.exec(line.trim())
    if (!match) continue
    const mark = match[1]
    const name = match[2].replace(/\s+/g, " ").trim()
    if (!name) continue
    phases.push({
      index: phases.length + 1,
      name,
      open: mark === undefined || mark === " ",
    })
  }
  return phases
}

export function openPhases(phases: readonly Phase[]) {
  return phases.filter((phase) => phase.open)
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

// The phase token after `[label] <task>`, if any: a number, a quoted name, or a name that matches the brief.
export function phaseRefIn(description: string, phases: readonly Phase[]): string | undefined {
  const stripped = description.replace(/^\[[^\]]+\]\s+\S+\s*/, "")
  const numbered = /^phase\s+(\d+)\b/i.exec(stripped)
  if (numbered) return numbered[1]
  const quoted = /^phase\s+"([^"]+)"/i.exec(stripped)
  if (quoted) return quoted[1].trim()
  const byLength = [...phases].sort((a, b) => b.name.length - a.name.length)
  for (const phase of byLength) {
    if (new RegExp(`^phase\\s+${escapeRegExp(phase.name)}(?:\\s|$)`, "i").test(stripped)) return phase.name
  }
  if (/^phase\b/i.test(stripped)) {
    const rest = stripped.replace(/^phase\s+/i, "").trim()
    if (rest) return rest.split(/\s+/).join(" ")
  }
  return undefined
}

// Resolve a ref to one phase. Numbers are 1-based list indices; names match case-insensitively.
export function resolvePhase(phases: readonly Phase[], ref: string): Phase | undefined {
  const trimmed = ref.trim()
  if (/^\d+$/.test(trimmed)) {
    const index = Number(trimmed)
    return phases.find((phase) => phase.index === index)
  }
  const lower = trimmed.toLowerCase()
  return (
    phases.find((phase) => phase.name.toLowerCase() === lower) ??
    phases.find((phase) => phase.name.toLowerCase().startsWith(lower))
  )
}

export function phasePromptNote(phase: Phase) {
  return renderTemplate("handoff/phase.md", { index: phase.index, name: phase.name })
}
