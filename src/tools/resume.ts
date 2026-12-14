import { recommendContinuation, type ContinuationPlan, type SessionContinuation } from "../store/resume.ts"
import type { Store } from "../store/paths.ts"

export const RESUME_USAGE = "Usage: /chief-resume [session]"

const REFUSED = `${RESUME_USAGE}\nThe command takes an optional session and does not change files.`

/**
 * Read-only continuation. Reconstructs each open brief, or one named brief, and
 * recommends what to continue. Does not attach a chat or change files.
 */
export async function chiefResume(store: Store, text = "") {
  const parsed = parseResumeArgs(text)
  if (!parsed.ok) return parsed.error
  const plan = await recommendContinuation(store, parsed.session)
  if (plan.missing) return `No session brief for ${parsed.session}. Check the session, slug, or attached chat.`
  return renderContinuation(plan)
}

export function renderContinuation(plan: ContinuationPlan) {
  const lines = [plan.recommendation]
  for (const session of plan.sessions) {
    lines.push("", ...sessionLines(session))
  }
  if (plan.recovery > 0) {
    const noun = plan.recovery === 1 ? "finding stays" : "findings stay"
    lines.push("", `Recovery: ${plan.recovery} ${noun} with /chief-doctor. This command does not change files.`)
  }
  return lines.join("\n")
}

function parseResumeArgs(text: string): { ok: true; session?: string } | { ok: false; error: string } {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length) return { ok: true }
  if (tokens.length > 1 || tokens[0].startsWith("-")) return { ok: false, error: REFUSED }
  return { ok: true, session: tokens[0] }
}

function sessionLines(session: SessionContinuation) {
  const lines = [heading(session)]
  if (session.status !== "unbound" && session.chats.length) lines.push(`Chats: ${session.chats.join(", ")}`)
  lines.push(`Goal: ${session.goal ?? "none recorded."}`)
  if (!session.decisions.length) lines.push("Decisions: none recorded.")
  else lines.push("Decisions", ...session.decisions.map(decisionLine))
  lines.push(...bucket("Completed", session.completed.map((attempt) => attempt.summary)))
  lines.push(...bucket("Interrupted", session.interrupted.map((attempt) => attempt.summary)))
  if (session.closed.length) lines.push(...bucket("Closed", session.closed.map((attempt) => attempt.summary)))
  lines.push(...bucket("Ready", session.ready.map((work) => work.summary)))
  return lines
}

function decisionLine(decision: SessionContinuation["decisions"][number]) {
  const answer = /[.!?]$/.test(decision.answer) ? decision.answer : `${decision.answer}.`
  return `- D${decision.n} (${decision.date}): ${decision.question} — ${answer}`
}

function heading(session: SessionContinuation) {
  if (session.status === "unbound") return "No session brief"
  const slug = session.slug && session.slug !== session.session ? ` (${session.slug})` : ""
  return `Session ${session.session}${slug} — ${session.title} (${session.status})`
}

function bucket(name: string, items: string[]) {
  if (!items.length) return [`${name}: none.`]
  return [name, ...items.map((item) => `- ${item}`)]
}
