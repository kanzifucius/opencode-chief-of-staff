import { randomBytes } from "node:crypto"
import { appendFile, readFile } from "node:fs/promises"
import { DEFAULTS, type Config } from "./config.ts"
import { loadLine, type Rating, type Size } from "./sizing.ts"
import type { Store } from "./state.ts"
import { worktreeFor } from "./worktrees.ts"

// Class label at the start of a delegation's description -> tier.
export const ROUTES: Record<string, string> = {
  "lookup": "cheap",
  "size": "cheap",
  "gather": "wide",
  "gather/deep": "mid",
  "impl/low": "cheap",
  "impl/normal": "mid",
  "impl/high": "strong",
  "review": "strong",
  "escalate": "strong",
}

type Input = { agent: string; description?: string; prompt?: string; model?: string; sessionID?: string }
type Listed = { providerID: string; id: string; variants: readonly { id: string }[] }

function editDistance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 3
  let prev = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      next[j] = Math.min(next[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    prev = next
  }
  return prev[b.length]
}

function nearest(id: string, known: readonly string[]) {
  let best = ""
  let score = 3
  for (const candidate of known) {
    if (candidate === id) continue
    const distance = editDistance(candidate, id)
    if (distance > 0 && distance < score) {
      best = candidate
      score = distance
    }
  }
  return score <= 2 ? best : ""
}

// Names in the tier lists that are not in the live model list. Default fallbacks that are
// simply absent stay quiet; a missing first choice, a user-set name, or a near miss is a warning.
export function modelWarnings(cfg: Config, listed: readonly Listed[]) {
  const known = new Map(listed.map((model) => [`${model.providerID}/${model.id}`, model]))
  const ids = [...known.keys()]
  const warnings: string[] = []
  for (const [tier, refs] of Object.entries(cfg.tiers)) {
    if (!refs?.length) continue
    const userSet = (DEFAULTS.tiers[tier] ?? []).join("\0") !== refs.join("\0")
    const missing: string[] = []
    let available = 0
    for (const ref of refs) {
      const [id, variant] = ref.split("#")
      const found = known.get(id)
      if (!found) {
        missing.push(ref)
        const near = nearest(id, ids)
        if (near) warnings.push(`Tier "${tier}": ${ref} is not in the model list. Did you mean ${near}?`)
        continue
      }
      available++
      if (variant !== undefined && !found.variants.some((item) => item.id === variant) && (userSet || ref === refs[0])) {
        const have = found.variants.map((item) => item.id)
        warnings.push(`Tier "${tier}": ${id} has no variant "${variant}"${have.length ? ` (available: ${have.join(", ")})` : ""}.`)
      }
    }
    if (available === 0) {
      warnings.push(`Tier "${tier}": none of the configured models are in the model list (${refs.join(", ")}).`)
      continue
    }
    const tell = missing.filter((ref) => !warnings.some((warning) => warning.includes(ref) && warning.includes("Did you mean")))
    if (userSet) {
      for (const ref of tell) warnings.push(`Tier "${tier}": ${ref} is not in the model list.`)
    } else if (tell.includes(refs[0])) {
      warnings.push(`Tier "${tier}": ${refs[0]} is not in the model list. The first available model in that tier will be used.`)
    }
  }
  return warnings
}
type Call = { sessionID: string; id?: string; input: unknown }

// What the plugin knows about a child session it started: enough to move it and to check it afterwards.
// `call` is the parent tool call, so the narration of this child can be attached to that result.
export type Job = { parent: string; task: string; label: string; worktree?: string; report?: string; call?: string }
export const REF = /Ref: (cos-[0-9a-f]{8})/

export function makeRouter(
  cfg: Config,
  store: Store,
  models: () => Promise<readonly Listed[]>,
  pending: Map<string, Job>,
  activity?: Map<string, string[]>,
  warnings: readonly string[] = [],
) {
  const strong = new Map<string, number>()
  let told = false

  const pick = async (tier: string) => {
    const listed = await models()
    for (const [index, ref] of cfg.tiers[tier].entries()) {
      const [id, variant] = ref.split("#")
      const found = listed.find((m) => `${m.providerID}/${m.id}` === id)
      if (!found) continue
      const known = variant === undefined || found.variants.some((v) => v.id === variant)
      return { model: known ? ref : id, index }
    }
    throw new Error(`No model in tier "${tier}" is available. Tried: ${cfg.tiers[tier].join(", ")}`)
  }

  // Runs before every `subagent` call in the home repo. Rejects by throwing; otherwise rewrites the call.
  return async (event: Call) => {
    const input: Input = { ...(event.input as Input) }
    const match = /^\[([a-z/-]+)\](?:\s+([A-Za-z0-9][\w.-]*))?/.exec(input.description ?? "")
    let label = match?.[1]
    const task = match?.[2] ?? ""
    const followUp = input.sessionID !== undefined
    const entry: Record<string, unknown> = { event: "route", parent: event.sessionID, child: input.sessionID, agent: input.agent, label, task: match?.[2] }
    const reject = async (message: string) => {
      await store.record({ ...entry, rejected: message })
      return new Error(message)
    }
    const relabel = (to: string) => {
      entry.corrected = `${label} -> ${to}`
      input.description = input.description!.replace(`[${label}]`, `[${to}]`)
      label = to
    }
    // The label decides the model, so drop any model the caller passed.
    delete input.model
    // New delegations need a label. A follow-up may omit it to keep the child's model.
    if (label !== undefined || !followUp) {
      if (label === undefined || !(label in ROUTES) || (label === "escalate" && !followUp))
        throw await reject(`Start the description with one class label: ${Object.keys(ROUTES).map((k) => `[${k}]`).join(" ")}. [escalate] needs a sessionID.`)

      // The gate: code, not the caller, decides whether gathering is needed, on which tier, how complex the task is,
      // and where the child runs.
      const kind = label.split("/")[0]
      const work = kind === "impl" || kind === "review"
      const gated =
        (cfg.sizing && (kind === "size" || kind === "gather" || kind === "impl")) ||
        (cfg.complexity && kind === "impl") ||
        ((cfg.briefs || cfg.worktrees) && work)
      if (gated && !task) throw await reject(`Put the task id straight after the label, for example "[${label}] T-12 short title".`)
      const context = store.file("context", `${task}.md`)
      const size = cfg.sizing && gated ? await store.load<Size>("size", task) : undefined
      const rated = cfg.complexity && gated && work ? await store.load<Rating>("complexity", task) : undefined
      const notes: string[] = []
      let track: { ref: string; job: Job } | undefined

      if (cfg.sizing && kind === "size") notes.push(`Task id: ${task}.`)
      if (cfg.sizing && (kind === "gather" || kind === "impl") && !size && (cfg.lowNeedsSize || rated?.level !== "low"))
        throw await reject(`No size recorded for ${task}. If you can name every file the task needs, call task_size yourself; otherwise send scout "[size] ${task}".`)
      if (kind === "gather" && size) {
        if (!size.gather)
          throw await reject(`${task} is light (${loadLine(size)}). No gathering; ${cfg.complexity ? "call task_complexity, then send the worker" : "send the worker"}.`)
        if (label !== size.gather) relabel(size.gather)
        notes.push(`Write the context file to ${context}. The sized file list is in ${store.file("size", `${task}.json`)}.`)
      }
      if (kind === "impl") {
        const text = size?.gather ? await readFile(context, "utf8").catch(() => "") : undefined
        if (size?.gather && !text?.trim())
          throw await reject(`${task} is heavy (${loadLine(size)}) and ${context} does not exist. Send scout "[${size.gather}] ${task}" first.`)
        if (cfg.complexity) {
          if (!rated) throw await reject(`No complexity recorded for ${task}. Call task_complexity with the task id and your answers.`)
          if (label !== `impl/${rated.level}`) relabel(`impl/${rated.level}`)
        }
        if (size && text) {
          if (!text.includes(loadLine(size))) await appendFile(context, `${text.endsWith("\n") ? "" : "\n"}\n${loadLine(size)}\n`)
          notes.push(`Context file: ${context}. Read it first and do not re-gather what it covers.`)
        }
      }
      if (work) {
        // The implementer must not review itself, so a review never reuses a session.
        if (kind === "review" && followUp) throw await reject("A review starts a fresh session. Send [review] without a sessionID.")
        const job: Job = { parent: event.sessionID, task, label, call: event.id }
        const mine: string[] = []
        if (cfg.briefs) {
          const brief = store.file("briefs", `${task}.md`)
          const template = store.file("briefs", "_template.md")
          const text = await readFile(brief, "utf8").catch(() => undefined)
          if (text === undefined)
            throw await reject(`No brief for ${task}. Write ${brief} first, using ${template} as the pattern. It needs a line that starts with "Done when:" and names the commands that must pass.`)
          if (!/^Done when:/im.test(text))
            throw await reject(`The brief ${brief} has no "Done when:" line. Add a line that starts with "Done when:" and names the commands that must pass. See ${template}.`)
          mine.push(`Brief: ${brief}. Read it first; it is the whole task.`)
        }
        if (cfg.worktrees) {
          const touched = [...(size?.paths ?? []), ...(rated?.paths ?? [])]
          const worktree = await worktreeFor(cfg, store, task, touched, rated?.paths ?? []).catch(async (error: Error) => {
            throw await reject(error.message)
          })
          if (worktree) {
            job.worktree = worktree.path
            entry.worktree = worktree.path
            mine.push(`Worktree: ${worktree.path} on branch ${worktree.branch}. Your session has been moved there, so its AGENTS.md and skills are loaded. Work only inside it.`)
          }
        }
        if (cfg.briefs && kind === "impl") {
          job.report = store.file("reports", `${task}.md`)
          mine.push(`Report: write ${job.report}, then reply in at most ${cfg.replyLines} lines: status (done, blocked or needs-decision), decisions needed, what changed, and the checks you ran with their results.`)
        }
        if (cfg.briefs && kind === "review")
          mine.push(`Reply in at most ${cfg.replyLines} lines: verdict (approve or changes-needed), then findings, most serious first, each with file and line.`)
        // A new child is tracked by a reference in its prompt, which the prompt hook picks up when the child starts.
        if (!followUp && mine.length) {
          track = { ref: `cos-${randomBytes(4).toString("hex")}`, job }
          notes.push(...mine, `Ref: ${track.ref}`)
        }
      }
      if (gated) entry.load = size?.load

      const tier = ROUTES[label]
      if (tier === "strong") {
        const used = strong.get(event.sessionID) ?? 0
        if (used >= cfg.maxStrongPerSession)
          throw await reject(`Strong-tier limit of ${cfg.maxStrongPerSession} reached for this session. Ask the user before using it again.`)
        strong.set(event.sessionID, used + 1)
      }
      const picked = await pick(tier)
      input.model = picked.model
      if (track) pending.set(track.ref, track.job)
      input.prompt = (input.prompt ?? "") + notes.map((note) => `\n\n${note}`).join("")
      Object.assign(entry, { label, tier, fallback: picked.index })
      const corrected = typeof entry.corrected === "string" ? ` Corrected ${entry.corrected}.` : ""
      const named = task && /^(size|gather|impl|review)/.test(String(label)) ? ` ${task}` : ""
      if (!told && warnings.length) {
        told = true
        remember(activity, event.id, warnings.join(" "))
      }
      remember(activity, event.id, `Routed [${label}]${named} via ${input.agent} on ${tier} (${picked.model}).${corrected}`)
    } else {
      if (!told && warnings.length) {
        told = true
        remember(activity, event.id, warnings.join(" "))
      }
      remember(activity, event.id, `Continued ${input.agent} on its current model.`)
    }
    event.input = input
    await store.record({ ...entry, model: input.model ?? "unchanged" })
  }
}

function remember(activity: Map<string, string[]> | undefined, id: string | undefined, line: string) {
  if (!activity || !id) return
  const lines = activity.get(id) ?? []
  lines.push(line)
  activity.set(id, lines)
}
