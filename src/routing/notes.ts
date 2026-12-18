import { randomBytes } from "node:crypto"
import { docGaps, DONE_WHEN_ACCEPTED_FORMAT } from "../policy/doc.ts"
import type { Config } from "../config/resolve.ts"
import { renderTemplate } from "../templates.ts"
import { docHeadings } from "../policy/context.ts"
import {
  assertFixedPoint,
  axisReportName,
  specPrompt,
  standardsFiles,
  standardsPrompt,
} from "../policy/review.ts"
import type { ResolvedRoute, RouteInput } from "./labels.ts"
import type { GateResult } from "./gates.ts"
import { resolveTaskDoc } from "../store/sessions.ts"
import type { Store } from "../store/paths.ts"
import { prReportPath, reportPath } from "../store/layout.ts"
import type { TaskFile } from "../store/tasks.ts"
import { formatSeams, isPrLabel } from "../store/tasks.ts"
import { git } from "../store/paths.ts"
import { worktreeFor } from "../store/worktrees.ts"
import { areaPointerForRepo } from "../tools/areas.ts"
import type { Job } from "./router.ts"

export type Handoff = {
  notes: string[]
  track?: { ref: string; job: Job }
}

// Doc, worktree, report, and review-axis notes appended to the child prompt.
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
  const kind = route.kind
  const work = route.work
  const task = route.task
  const label = route.label
  const recorded = gate.recorded
  const followUp = route.followUp
  const axis = route.axis

  if (work) {
    if (kind === "review" && followUp)
      throw reject(`A review starts a fresh session. Send [review/${axis}] without a sessionID.`)
    const job: Job = { parent, task, label: label!, call }
    const mine: string[] = []
    if (cfg.sessions) {
      const sessionTemplate = store.file("sessions", "_template.md")
      const resolved = await resolveTaskDoc(store, task, recorded?.sessionKey)
      if (!resolved) {
        const hint = recorded?.sessionKey
          ? `Bind ${task} with task_open from that chief session (doneWhen / ac on the task; the ## Tasks checklist is generated), and fill the session spec Problem and Solution plus a per-task Done when:. See ${sessionTemplate}.`
          : `Call session_start + task_open. The session spec needs Problem and Solution, and the task a Done when: line that names the commands that must pass (see ${sessionTemplate}).`
        throw reject(`No session for ${task}. ${hint}`)
      }
      const gaps = docGaps(resolved.text)
      if (gaps.length) {
        const where = `session ${resolved.path} (task \`${task}\` entry)`
        throw reject(
          `The ${where} is incomplete (${gaps.join("; ")}). Fill Problem and Solution in the session spec, and give the task a Done when: line in the accepted form: ${DONE_WHEN_ACCEPTED_FORMAT}. See ${sessionTemplate}.`,
        )
      }
      mine.push(renderTemplate("handoff/session.md", { path: resolved.path, task }))
      if (resolved.entry.ac) mine.push(renderTemplate("handoff/ac.md", { ac: resolved.entry.ac }))
      const seams = formatSeams(resolved.entry.seams ?? recorded?.seams)
      if (seams) mine.push(renderTemplate("handoff/seams.md", { seams }))
    }
    if (cfg.worktrees) {
      const worktree = await worktreeFor(cfg, store, task).catch(async (error: Error) => {
        throw reject(error.message)
      })
      if (worktree) {
        job.worktree = worktree.path
        mine.push(renderTemplate("handoff/worktree.md", { path: worktree.path, branch: worktree.branch }))
        const context = await areaContext(cfg, store, worktree.repo)
        if (context) mine.push(context)
      }
    }
    if (axis) {
      await assertFixedPoint(job.worktree ?? recorded?.worktree, recorded?.baseCommit).catch((error: Error) => {
        throw reject(error.message)
      })
    }
    if (cfg.sessions && kind !== "review") {
      job.report = isPrLabel(label) ? await prReportPath(store, task) : await reportPath(store, task)
      mine.push(renderTemplate("handoff/report.md", { report: job.report, replyLines: cfg.replyLines }))
      if (kind === "impl" && recorded?.kind === "bug") {
        mine.push(renderTemplate("handoff/bug.md"))
      }
    }
    if (axis) {
      const delta = await reReviewNote(recorded, axis, job.worktree ?? recorded?.worktree)
      if (delta) mine.push(delta)
      const report = await reportPath(store, task, `-${axis}`)
      job.report = report
      if (axis === "standards") {
        const files = await standardsFiles([job.worktree ?? "", store.home])
        mine.push(standardsPrompt({ files, baseCommit: recorded?.baseCommit ?? "", report }))
      } else {
        const resolved = cfg.sessions ? await resolveTaskDoc(store, task, recorded?.sessionKey) : undefined
        const headings = resolved ? docHeadings(resolved.text) : {}
        mine.push(
          specPrompt({
            problem: headings.problem,
            solution: headings.solution,
            doneWhen: recorded?.doneWhen ?? headings.doneWhen,
            ac: recorded?.ac ?? resolved?.entry?.ac,
            seams: formatSeams(recorded?.seams),
            baseCommit: recorded?.baseCommit ?? "",
            report,
          }),
        )
      }
    }
    if (cfg.sessions && kind === "review")
      mine.push(renderTemplate("handoff/review-reply.md", { replyLines: cfg.replyLines }))
    if (!followUp && mine.length) {
      track = { ref: `cos-${randomBytes(4).toString("hex")}`, job }
      notes.push(...mine, `Ref: ${track.ref}`)
    }
  }
  return { notes, track }
}

// The repo's area, purpose and notes, so a child sees facts kept in the area file. Never throws.
async function areaContext(cfg: Config, store: Store, repo: string | undefined) {
  if (!cfg.areas || !repo) return undefined
  try {
    const found = await areaPointerForRepo(cfg, store.home, repo)
    if (!found) return undefined
    const { area, pointer } = found
    const lines = ["Area context:", `- Area: ${area.name} (${area.file})`]
    if (pointer.purpose) lines.push(`- Purpose: ${pointer.purpose}`)
    if (pointer.notes) lines.push(`- Notes: ${pointer.notes}`)
    if (pointer.checks) lines.push(`- Checks: ${pointer.checks}`)
    if (pointer.setup) lines.push(`- Setup: ${pointer.setup}`)
    if (pointer.deployedBy) lines.push(`- Deployed by: ${pointer.deployedBy}`)
    if (pointer.release) lines.push(`- Release: ${pointer.release}`)
    return lines.join("\n")
  } catch {
    return undefined
  }
}

// A repeat review names the commit range since the last reviewed commit and the findings still open.
async function reReviewNote(recorded: TaskFile | undefined, axis: "standards" | "spec", worktree: string | undefined) {
  const saved = (axis === "standards" ? recorded?.standardsRevision : recorded?.specRevision) ?? recorded?.reviewRevision
  const last = saved?.split(":")[0]
  if (!recorded || !last || !worktree) return undefined
  const head = await git(worktree, "rev-parse", "HEAD").catch(() => "")
  if (!head) return undefined
  const log = await git(worktree, "log", "--oneline", "--max-count=30", `${last}..${head}`).catch(() => "")
  const commits = last === head ? "none (same commit; only uncommitted changes, if any)" : log ? log.split("\n").map((line) => line.trim()).join("; ") : "unknown (the reviewed commit is not an ancestor)"
  const open = (recorded.reviewFindings ?? []).filter((item) => item.resolution === "open")
  const findings = open.length
    ? open.map((item) => `${item.id} [${item.axis ?? item.category}, ${item.severity}] ${item.location}: ${item.description}`).join(" | ")
    : "none recorded"
  return renderTemplate("handoff/re-review.md", { last: last.slice(0, 12), head: head.slice(0, 12), commits, findings })
}
