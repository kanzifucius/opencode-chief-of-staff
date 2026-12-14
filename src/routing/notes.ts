import { randomBytes } from "node:crypto"
import { briefGaps, DONE_WHEN_ACCEPTED_FORMAT } from "../policy/brief.ts"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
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
import { reportPath } from "../store/layout.ts"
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
      const legacyTemplate = store.file("sessions", "_legacy-brief.md")
      const sessionTemplate = store.file("sessions", "_template.md")
      const resolved = await resolveTaskBrief(store, task, recorded?.briefSession)
      if (!resolved) {
        const hint = recorded?.briefSession
          ? `Bind ${task} with task_open from that chief session (doneWhen / ac on the task; the ## Tasks checklist is generated), and ensure Goal:, Scope:, and a per-task Done when: are filled. See ${sessionTemplate}.`
          : `Call brief_ensure + task_open (or brief_migrate for open legacy briefs). Do not write new legacy brief files. The task needs Goal:, Scope:, and a Done when: line that names the commands that must pass (see ${sessionTemplate}; legacy pattern ${legacyTemplate}).`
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
        mine.push(renderTemplate("handoff/session.md", { path: resolved.path, task }))
        if (resolved.entry?.ac) mine.push(renderTemplate("handoff/ac.md", { ac: resolved.entry.ac }))
        const seams = formatSeams(resolved.entry?.seams ?? recorded?.seams)
        if (seams) mine.push(renderTemplate("handoff/seams.md", { seams }))
      } else {
        mine.push(renderTemplate("handoff/brief.md", { path: resolved.path }))
        const seams = formatSeams(recorded?.seams)
        if (seams) mine.push(renderTemplate("handoff/seams.md", { seams }))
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
        mine.push(renderTemplate("handoff/worktree.md", { path: worktree.path, branch: worktree.branch }))
      }
    }
    if (axis && cfg.reviewAxes) {
      await assertFixedPoint(job.worktree ?? recorded?.worktree, recorded?.baseCommit).catch((error: Error) => {
        throw reject(error.message)
      })
    }
    if (cfg.briefs && kind !== "review") {
      job.report = await reportPath(store, task)
      mine.push(renderTemplate("handoff/report.md", { report: job.report, replyLines: cfg.replyLines }))
      if (cfg.seams && kind === "impl" && rated?.level === "high") {
        mine.push(renderTemplate("handoff/test-first.md"))
      }
      if (recorded?.prototype) {
        mine.push(renderTemplate("handoff/prototype.md", { verdict: recorded.prototype }))
      }
      if (recorded?.prototypeOf) {
        mine.push(renderTemplate("handoff/prototype-task.md", { prototypeOf: recorded.prototypeOf }))
      }
    }
    if (axis && cfg.reviewAxes) {
      const report = await reportPath(store, task, `-${axis}`)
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
      mine.push(renderTemplate("handoff/review-reply.md", { replyLines: cfg.replyLines }))
    if (!followUp && mine.length) {
      track = { ref: `cos-${randomBytes(4).toString("hex")}`, job }
      notes.push(...mine, `Ref: ${track.ref}`)
    }
  }
  return { notes, track, phaseRecord }
}
