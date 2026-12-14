import { randomBytes } from "node:crypto"
import { briefGaps, DONE_WHEN_ACCEPTED_FORMAT } from "../policy/brief.ts"
import type { Config } from "../config/resolve.ts"
import { briefHeadings } from "../policy/context.ts"
import { openPhases, phasePromptNote, phaseRefIn, phasesOf, resolvePhase } from "../policy/phases.ts"
import {
  assertFixedPoint,
  axisReportName,
  specPrompt,
  standardsFiles,
  standardsPrompt,
} from "../policy/review.ts"
import type { ResolvedRoute, RouteInput } from "./labels.ts"
import type { GateResult } from "./gates.ts"
import { resolveTaskBrief } from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { formatSeams } from "../store/tasks.ts"
import { worktreeFor } from "../store/worktrees.ts"
import type { Job } from "./router.ts"

export type Handoff = {
  notes: string[]
  track?: { ref: string; job: Job }
  phaseRecord?: string
}

// Brief, worktree, report, and review-axis notes appended to the child prompt.
export async function handoffNotes(
  cfg: Config,
  store: Store,
  input: RouteInput,
  route: ResolvedRoute,
  gate: GateResult,
  parent: string,
  call: string | undefined,
  reject: (message: string) => Error,
): Promise<Handoff> {
  const notes = [...gate.notes]
  let track: { ref: string; job: Job } | undefined
  let phaseRecord: string | undefined
  const kind = route.kind
  const work = route.work
  const task = route.task
  const label = route.label
  const recorded = gate.recorded
  const size = gate.size
  const rated = gate.rated
  const followUp = route.followUp
  const axis = route.axis

  if (work) {
    if (kind === "review" && followUp)
      throw reject(
        axis
          ? `A review starts a fresh session. Send [review/${axis}] without a sessionID.`
          : "A review starts a fresh session. Send [review] without a sessionID.",
      )
    const job: Job = { parent, task, label: label!, call }
    const mine: string[] = []
    if (cfg.briefs) {
      const legacyTemplate = store.file("briefs", "_template.md")
      const sessionTemplate = store.file("sessions", "_template.md")
      const resolved = await resolveTaskBrief(store, task, recorded?.briefSession)
      if (!resolved) {
        const hint = recorded?.briefSession
          ? `Bind ${task} with task_open from that chief session (doneWhen / ac on the task; the ## Tasks checklist is generated), and ensure Goal:, Scope:, and a per-task Done when: are filled. See ${sessionTemplate}.`
          : `Call brief_ensure + task_open (or brief_migrate for open legacy briefs). Do not write new ${store.file("briefs", `${task}.md`)} files. The task needs Goal:, Scope:, and a Done when: line that names the commands that must pass (see ${sessionTemplate}; legacy pattern ${legacyTemplate}).`
        throw reject(`No brief for ${task}. ${hint}`)
      }
      const gaps = briefGaps(resolved.text)
      if (gaps.length) {
        const where =
          resolved.source === "session"
            ? `session brief ${resolved.path} (task \`${task}\` entry)`
            : `brief ${resolved.path}`
        throw reject(
          `The ${where} is incomplete (${gaps.join("; ")}). Add Goal:, Scope:, and a Done when: line in the accepted form: ${DONE_WHEN_ACCEPTED_FORMAT}. See ${resolved.source === "session" ? sessionTemplate : legacyTemplate}.`,
        )
      }
      if (resolved.source === "session") {
        mine.push(
          `Session brief: ${resolved.path}; Task: \`${task}\`. Read the session Goal/Scope and this task's Done when / AC; do not assume sibling tasks.`,
        )
        if (resolved.entry?.ac) mine.push(`AC: ${resolved.entry.ac}`)
        const seams = formatSeams(resolved.entry?.seams ?? recorded?.seams)
        if (seams) mine.push(`Seams: ${seams}`)
      } else {
        mine.push(`Brief: ${resolved.path}. Read it first; it is the whole task.`)
        const seams = formatSeams(recorded?.seams)
        if (seams) mine.push(`Seams: ${seams}`)
      }
      if (kind === "impl" && resolved.source === "legacy") {
        const phases = phasesOf(resolved.text)
        if (phases && openPhases(phases).length > 1) {
          const open = openPhases(phases)
          const listed = open.map((phase) => `${phase.index}. ${phase.name}`).join("; ")
          const ref = phaseRefIn(input.description ?? "", phases)
          if (!ref) {
            throw reject(
              `The brief for ${task} has ${open.length} open phases. Name one in the description, for example "[${label}] ${task} phase ${open[0].index}" or "[${label}] ${task} phase ${open[0].name}". Open: ${listed}. Prefer checklist tasks on the session brief for new work.`,
            )
          }
          const picked = resolvePhase(phases, ref)
          if (!picked) {
            throw reject(
              `No phase matching "${ref}" in the brief for ${task}. Use a list index or an open phase name. Open: ${listed}.`,
            )
          }
          if (!picked.open) {
            throw reject(
              `Phase ${picked.index} (${picked.name}) is already done in the brief for ${task}. Pick an open phase. Open: ${listed}.`,
            )
          }
          mine.push(phasePromptNote(picked))
          phaseRecord = `${picked.index}. ${picked.name}`
        }
      }
    }
    if (cfg.worktrees) {
      const touched = [...(size?.paths ?? []), ...(rated?.paths ?? [])]
      const worktree = await worktreeFor(cfg, store, task, touched, rated?.paths ?? []).catch(async (error: Error) => {
        throw reject(error.message)
      })
      if (worktree) {
        job.worktree = worktree.path
        mine.push(`Worktree: ${worktree.path} on branch ${worktree.branch}. Your session has been moved there, so its AGENTS.md and skills are loaded. Work only inside it.`)
      }
    }
    if (axis && cfg.reviewAxes) {
      await assertFixedPoint(job.worktree ?? recorded?.worktree, recorded?.baseCommit).catch((error: Error) => {
        throw reject(error.message)
      })
    }
    if (cfg.briefs && kind !== "review") {
      job.report = store.file("reports", `${task}.md`)
      mine.push(`Report: write ${job.report}, then reply in at most ${cfg.replyLines} lines: status (done, blocked or needs-decision), decisions needed, what changed, and the checks you ran with their results.`)
      if (cfg.seams && kind === "impl" && rated?.level === "high") {
        mine.push(
          "Test-first: write one failing test at a recorded seam, run it, then change product code, then run Done when. The report must include a Red: line naming the failing command and a Green: line naming the passing command.",
        )
      }
      if (recorded?.prototype) {
        mine.push(`Prototype verdict: ${recorded.prototype}. Quote this verdict. Do not cherry-pick a prototype branch wholesale.`)
      }
      if (recorded?.prototypeOf) {
        mine.push(
          `This task is a throwaway prototype for ${recorded.prototypeOf}. Keep the branch off the product pull request unless the chief records that the verdict is the implementation.`,
        )
      }
    }
    if (axis && cfg.reviewAxes) {
      const report = store.file("reports", axisReportName(task, axis))
      job.report = report
      if (axis === "standards") {
        const files = await standardsFiles([job.worktree ?? "", store.home])
        mine.push(standardsPrompt({ files, baseCommit: recorded?.baseCommit ?? "", report }))
      } else {
        const resolved = cfg.briefs ? await resolveTaskBrief(store, task, recorded?.briefSession) : undefined
        const headings = resolved ? briefHeadings(resolved.text) : {}
        mine.push(
          specPrompt({
            goal: headings.goal,
            scope: headings.scope,
            doneWhen: recorded?.doneWhen ?? headings.doneWhen,
            ac: recorded?.ac ?? resolved?.entry?.ac,
            seams: formatSeams(recorded?.seams),
            baseCommit: recorded?.baseCommit ?? "",
            report,
          }),
        )
      }
    }
    if (cfg.briefs && kind === "review")
      mine.push(`Reply in at most ${cfg.replyLines} lines: verdict (approve or changes-needed), then findings, most serious first, each with file and line.`)
    if (!followUp && mine.length) {
      track = { ref: `cos-${randomBytes(4).toString("hex")}`, job }
      notes.push(...mine, `Ref: ${track.ref}`)
    }
  }
  return { notes, track, phaseRecord }
}
