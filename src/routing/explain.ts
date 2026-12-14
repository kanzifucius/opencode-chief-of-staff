import type { StrictActual } from "../config/model-cert.ts"
import type { Config } from "../config/resolve.ts"
import type { TaskFile } from "../store/task-types.ts"
import { formatActiveProfile } from "./profile-command.ts"
import { nextProfile } from "./profiles.ts"

type RouteTask = Pick<TaskFile, "task" | "routeProfile" | "verify" | "profileAdvanced" | "model" | "modelActual" | "modelMatch" | "agent" | "label" | "tier">
type ProfileConfig = Pick<Config, "profile" | "profileOrder" | "profiles">

export type RoutingExplanation = {
  lines: string[]
  refusal?: string
  nextProfile?: string
  onProfile: string
}

// Session profile, the task's route cursor, and the profile the next implement would use.
export function routingLines(
  cfg: ProfileConfig,
  sessionProfile: string,
  task: Omit<RouteTask, "task"> | undefined,
  notes: readonly string[] = [],
): RoutingExplanation {
  const routed = sessionProfile === cfg.profile ? cfg : { ...cfg, profile: sessionProfile }
  const onProfile = nextProfile(routed, task, false)
  const lines = [...formatActiveProfile(cfg, sessionProfile).split("\n")]
  if (!task) {
    lines.push("The archive does not store a route profile.")
    lines.push(...notes)
    return { lines, onProfile }
  }
  if (task.routeProfile && cfg.profiles[task.routeProfile]) {
    lines.push(`Task route profile: ${task.routeProfile}`)
    if (task.routeProfile !== sessionProfile)
      lines.push(`The task keeps ${task.routeProfile}. The session profile is ${sessionProfile}.`)
  } else if (task.routeProfile) {
    lines.push(`Recorded route profile ${task.routeProfile} is missing from models.profiles. The next route starts on the session profile.`)
  } else {
    lines.push("No route profile is recorded. The next implement, escalate, or review starts on the session profile.")
  }
  let refusal: string | undefined
  let advanced: string | undefined
  if (task.verify === "fail" && !task.profileAdvanced) {
    try {
      advanced = nextProfile(routed, task, true)
      if (advanced !== onProfile) lines.push(`Verify failed. The next implement or escalate uses ${advanced}.`)
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error)
      lines.push(refusal)
    }
  } else if (task.profileAdvanced) {
    lines.push(`A failed verify already advanced this task to ${onProfile}. Later implement calls stay there until the next verify.`)
  }
  const route = routeLine(task)
  if (route) lines.push(route)
  lines.push(...notes)
  return { lines, refusal, nextProfile: advanced, onProfile }
}

export function modelMismatchFact(task: Pick<RouteTask, "task" | "model" | "modelActual" | "modelMatch">, strictActual: StrictActual) {
  if (task.modelMatch !== "mismatch") return { blocks: false as const, line: undefined }
  const detail = `requested ${task.model ?? "(none)"}, actual ${task.modelActual ?? "(unknown)"}`
  switch (strictActual) {
    case "refuse":
      return {
        blocks: true as const,
        line: `Model mismatch for ${task.task}: ${detail}. Fix the route or set models.strictActual to flag/off before continuing.`,
      }
    case "flag":
      return {
        blocks: false as const,
        line: `Model mismatch is recorded (${detail}). models.strictActual is flag. A mismatch marks the task needs-decision.`,
      }
    case "off":
      return {
        blocks: false as const,
        line: `Model mismatch is recorded (${detail}). models.strictActual is off, so the mismatch stays on the task record.`,
      }
    default: {
      const never: never = strictActual
      return never
    }
  }
}

function routeLine(task: Omit<RouteTask, "task">) {
  const bits = [
    task.label ? `[${task.label}]` : undefined,
    task.agent ? `via ${task.agent}` : undefined,
    task.model ? `on ${task.model}` : undefined,
    task.tier ? `role ${task.tier}` : undefined,
  ].filter((bit): bit is string => Boolean(bit))
  return bits.length ? `Last route: ${bits.join(" ")}` : undefined
}
