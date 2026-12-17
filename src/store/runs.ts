import { appendEvent } from "./events.ts"
import type { Check } from "../policy/evidence.ts"
import { implementationRevision } from "./revision.ts"
import { createHash } from "node:crypto"
import { mkdir, stat } from "node:fs/promises"
import path from "node:path"
import type { Job } from "../routing/router.ts"
import { writeAtomic } from "./atomic.ts"
import { sessionSpendFrom, type SessionSpend } from "./cost.ts"
import { parseRunId, type RunId } from "./identifiers.ts"
import { git, type Store } from "./paths.ts"
import { reportPath } from "./layout.ts"

export type RunResult = {
  status: "done" | "blocked" | "needs-decision"
  summary: string
  evidence: string[]
  checks?: Check[]
  changedFiles: string[]
  issues: string[]
}

export type Run = Job & {
  result?: RunResult
  // The worktree commit when the result was submitted. A repeat submit at the same commit and status is idempotent.
  resultCommit?: string
  runId: RunId
  agent: string
  routedAt: string
  child?: string
  startedAt?: string
  finishedAt?: string
  actual?: string
  outcome?: string
  reportWritten?: boolean
  spend?: SessionSpend
  duplicatePrompts?: number
  duplicateIdles?: number
}

/** File key under `run-sessions/`. Reconciliation hashes child sessions the same way. */
export const runSessionKey = (child: string) => createHash("sha256").update(child).digest("hex")
const sessionKey = runSessionKey
const now = () => new Date().toISOString()

async function headCommit(worktree: string | undefined) {
  if (!worktree) return undefined
  return git(worktree, "rev-parse", "HEAD").catch(() => undefined)
}

async function locked<T>(store: Store, ref: string, change: (run?: Run) => Promise<T>) {
  if (!/^cos-[a-f0-9]{8}$/.test(ref)) throw new Error("Invalid run reference")
  return store.withLock(`run:${ref}`, "run", async () =>
    change(await store.load<Run>("runs", ref)))
}

export function routeRun(store: Store, ref: string, job: Job, agent: string, requested?: string, note?: string) {
  return locked(store, ref, async existing => {
    const reasons = (label: string, chosen: string, model?: string) =>
      [`${label} → ${chosen} (${model ?? "agent default"})`, ...(note ? [note] : [])]
    if (existing) {
      await appendEvent(store, { kind: "routing", action: "routed", actor: existing.parent || "chief", task: existing.task,
        runId: ref, reasons: reasons(existing.label, existing.agent, existing.requested) }, `route:${ref}`)
      throw new Error(`Run ${ref} already exists`)
    }
    const run: Run = { ...job, runId: parseRunId(ref)!, agent, requested, routedAt: now() }
    await store.save("runs", ref, run)
    await appendEvent(store, { kind: "routing", action: "routed", actor: job.parent || "chief", task: job.task,
      runId: ref, reasons: reasons(job.label, agent, requested) }, `route:${ref}`)
    return run
  })
}

export async function reportStamp(file: string) {
  const data = await stat(file, { bigint: true }).catch(error => {
    if (error.code !== "ENOENT") throw error
  })
  return data ? `${data.ino}:${data.mtimeNs}` : undefined
}

export function bindRun(store: Store, ref: string, child: string) {
  return locked(store, ref, async run => {
    if (!run) return
    if (run.child) {
      run.duplicatePrompts = (run.duplicatePrompts ?? 0) + 1
      await store.save("runs", ref, run)
      await appendEvent(store, { kind: "lifecycle", action: "started", actor: run.child, task: run.task,
        runId: ref, reasons: [`${run.agent} accepted ${run.label}`] }, `start:${ref}`)
      return
    }
    if (run.report && run.label.startsWith("review/")) run.previousReport = await reportStamp(run.report)
    if (run.worktree && (run.label === "review" || run.label.startsWith("review/")))
      run.reviewRevision = await implementationRevision(store, run.worktree)
    run.child = child
    run.startedAt = now()
    await store.save("run-sessions", sessionKey(child), { ref })
    await store.save("runs", ref, run)
    await appendEvent(store, { kind: "lifecycle", action: "started", actor: child, task: run.task,
      runId: ref, reasons: [`${run.agent} accepted ${run.label}`] }, `start:${ref}`)
    return run
  })
}

export async function runForSession(store: Store, child: string) {
  const index = await store.load<{ ref: string }>("run-sessions", sessionKey(child))
  if (!index) return
  const run = await store.load<Run>("runs", index.ref)
  return run?.child === child ? run : undefined
}

export async function submitRun(store: Store, child: string, task: string, result: RunResult, markdown: string) {
  const bound = await runForSession(store, child)
  if (!bound) throw new Error("task_submit requires a routed child session.")
  return locked(store, bound.runId, async run => {
    if (!run || run.child !== child || run.task !== task) throw new Error("Task does not match this run.")
    if (run.result) {
      if (JSON.stringify(run.result) === JSON.stringify(result)) {
        await appendEvent(store, { kind: "lifecycle", action: "submitted", actor: child, task,
          runId: run.runId, reasons: [run.result.status, run.result.summary] }, `submit:${run.runId}`)
        return `Already submitted ${run.runId}.`
      }
      const commit = await headCommit(run.worktree)
      if (run.result.status === result.status && run.resultCommit === commit) {
        await appendEvent(store, { kind: "lifecycle", action: "submitted", actor: child, task,
          runId: run.runId, reasons: [run.result.status, run.result.summary] }, `submit:${run.runId}`)
        return `Already submitted ${run.runId} (same commit and status; the first result is kept).`
      }
      throw new Error(`Conflicting result for ${run.runId}: it was submitted as ${run.result.status}${run.resultCommit ? ` at ${run.resultCommit.slice(0, 12)}` : ""}, this call has ${result.status}${commit ? ` at ${commit.slice(0, 12)}` : ""}.`)
    }
    if (run.finishedAt) throw new Error(`Run ${run.runId} has finished.`)
    const report = run.report ?? await reportPath(store, task)
    await mkdir(path.dirname(report), { recursive: true })
    await writeAtomic(report, markdown)
    run.result = result
    run.resultCommit = await headCommit(run.worktree)
    await store.save("runs", run.runId, run)
    await appendEvent(store, { kind: "lifecycle", action: "submitted", actor: child, task,
      runId: run.runId, reasons: [result.status, result.summary] }, `submit:${run.runId}`)
    return `Submitted ${run.runId}.`
  })
}

export function observeRun(store: Store, ref: RunId, child: string, observation: {
  actual?: string; info: unknown; reportWritten?: boolean; outcome?: string
}, commit?: (duplicate: boolean, result?: RunResult) => Promise<string | undefined>) {
  return locked(store, ref, async run => {
    if (!run || run.child !== child) return
    const outcome = commit ? await commit(Boolean(run.finishedAt), run.result) : observation.outcome
    run.spend = sessionSpendFrom(observation.info, run.spend) ?? run.spend
    if (run.finishedAt) {
      run.duplicateIdles = (run.duplicateIdles ?? 0) + 1
    } else {
      run.actual = observation.actual ?? run.actual
      run.reportWritten = run.result ? true : observation.reportWritten
      if (outcome) {
        run.finishedAt = now()
        run.outcome = outcome
      }
    }
    await store.save("runs", ref, run)
    if (run.finishedAt && run.outcome) await appendEvent(store, {
      kind: run.label === "review" || run.label.startsWith("review/") ? "review" : "lifecycle",
      action: "finished", actor: child, task: run.task, runId: ref, reasons: [`${run.label}: ${run.outcome}`],
    }, `finish:${ref}`)
  })
}
