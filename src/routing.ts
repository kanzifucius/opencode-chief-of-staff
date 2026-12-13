import { randomBytes } from "node:crypto"
import { briefGaps, DONE_WHEN_ACCEPTED_FORMAT } from "./board.ts"
import { builtinAgentIds, DEFAULTS, parseDelegate, type Config, type DelegateEntry } from "./config.ts"
import { budgetBlocks } from "./cost.ts"
import { compareModels, listedModelIndex } from "./model-cert.ts"
import { nextProfile, profileModelRef, resolveProfileModel, roleForLabel } from "./profiles.ts"
import { mapMaxLines, mapsForPaths, resolveMapRepo } from "./maps.ts"
import { openPhases, phasePromptNote, phaseRefIn, phasesOf, resolvePhase } from "./phases.ts"
import {
  assertFixedPoint,
  axisReportName,
  reviewAxisOf,
  reviewComplete,
  specPrompt,
  standardsFiles,
  standardsPrompt,
} from "./review.ts"
import { briefHeadings } from "./context.ts"
import { resolveTaskBrief } from "./sessions.ts"
import { isSimpleSelfImpl, loadLine } from "./sizing.ts"
import type { Store } from "./state.ts"
import { bugReproduced } from "./bug.ts"
import { formatSeams, frontierRefusal, loadTask, seamsEmpty, upsertTask } from "./tasks.ts"
import { worktreeFor } from "./worktrees.ts"

// Class label at the start of a delegation's description -> tier.
export const ROUTES: Record<string, string> = {
  "lookup": "cheap",
  "size": "cheap",
  "map": "cheap",
  "gather": "wide",
  "gather/deep": "mid",
  "impl/low": "cheap",
  "impl/normal": "mid",
  "impl/high": "strong",
  "review": "strong",
  "escalate": "strong",
}

type Input = { agent: string; description?: string; prompt?: string; model?: string; sessionID?: string }
type Listed = { providerID: string; id: string; modelID?: string; variants: readonly { id: string }[] }

const AVAILABLE_SAMPLE = 12

/** Format a short "available: a, b, …" clause for warnings (capped). */
export function availableSample(ids: readonly string[], limit = AVAILABLE_SAMPLE) {
  if (!ids.length) return "none listed"
  const shown = ids.slice(0, limit)
  const more = ids.length > limit ? `, … (+${ids.length - limit} more)` : ""
  return `${shown.join(", ")}${more}`
}

/**
 * Resolve a `provider/id` (no variant) against the live list: picker id first, then underlying
 * `Model.Info.modelID` so a tier entry can name either the alias or the real model id.
 * When matched via modelID, returns the picker id OpenCode expects.
 */
export function findListedModel(listed: readonly Listed[], providerSlashId: string) {
  const byPicker = listed.find((model) => `${model.providerID}/${model.id}` === providerSlashId)
  if (byPicker) return byPicker
  return listed.find((model) => {
    const underlying = model.modelID && String(model.modelID).trim()
    return Boolean(underlying) && `${model.providerID}/${underlying}` === providerSlashId
  })
}

/** Picker ref to send to OpenCode for a listed model (`provider/id` or `provider/id#variant`). */
export function pickerRef(model: Listed, variant?: string) {
  const base = `${model.providerID}/${model.id}`
  return variant ? `${base}#${variant}` : base
}

// OpenCode's child-session Composer omits the model row (anomalyco/opencode#50795). The subagent
// tool uses `description` as the child session title, so append the routed model there.
export function titleWithModel(description: string | undefined, model: string) {
  const base = (description ?? "").trimEnd()
  if (!model) return base
  const mark = ` · ${model}`
  if (base.endsWith(mark) || base.includes(mark)) return base
  return base ? `${base}${mark}` : model
}

// When a user-defined agent runs (delegate map or [agent/<id>] pass-through), put the resolved
// id and a short tag in the child session title so a remap whose label differs from the id is clear.
export function titleWithAgent(
  description: string | undefined,
  agent: string,
  kind: "mapped" | "pass-through",
) {
  const base = (description ?? "").trimEnd()
  if (!agent) return base
  const mark = ` · ${agent} (${kind})`
  if (base.endsWith(mark) || base.includes(mark)) return base
  return base ? `${base}${mark}` : `${agent} (${kind})`
}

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

/** Built-in routing tiers that must have at least one live model when models.strictTiers is refuse. */
export const REQUIRED_TIERS = new Set(["cheap", "wide", "mid", "strong"])

export type ModelWarningResult = {
  warnings: string[]
  /** Tier names whose configured list has no live model (empty live list is excluded). */
  emptyTiers: string[]
  /** Required tiers (cheap/wide/mid/strong) with no live model — used by models.strictTiers refuse. */
  emptyRequiredTiers: string[]
}

/** True when the live list includes at least one provider referenced by a required tier entry. */
export function tierProvidersPresent(cfg: Config, listed: readonly Listed[]) {
  const needed = new Set<string>()
  for (const [tier, refs] of Object.entries(cfg.tiers)) {
    if (!REQUIRED_TIERS.has(tier) || !refs?.length) continue
    for (const ref of refs) {
      const id = ref.split("#")[0]
      const slash = id.indexOf("/")
      if (slash > 0) needed.add(id.slice(0, slash))
    }
  }
  if (!needed.size) return true
  const have = new Set(listed.map((model) => model.providerID).filter(Boolean))
  return [...needed].some((provider) => have.has(provider))
}

// Names in the tier lists that are not in the live model list. Default fallbacks that are
// simply absent stay quiet; a missing first choice, a user-set name, or a near miss is a warning.
// Messages always say what was looked up and sample what the live list actually contained.
export function modelWarnings(cfg: Config, listed: readonly Listed[]): ModelWarningResult {
  const ids = [
    ...new Set(
      listed.flatMap((model) => {
        const picker = `${model.providerID}/${model.id}`
        const underlying = model.modelID && String(model.modelID).trim()
        return underlying && `${model.providerID}/${underlying}` !== picker
          ? [picker, `${model.providerID}/${underlying}`]
          : [picker]
      }),
    ),
  ].sort()
  const sample = availableSample(ids)
  const warnings: string[] = []
  const emptyTiers: string[] = []
  if (!listed.length) {
    warnings.push(
      `Could not validate tier models: the live model list is empty (looked up provider/id and provider/id#variant from models.tiers).`,
    )
    return { warnings, emptyTiers, emptyRequiredTiers: [] }
  }
  for (const [tier, refs] of Object.entries(cfg.tiers)) {
    if (!refs?.length) continue
    const userSet = (DEFAULTS.tiers[tier] ?? []).join("\0") !== refs.join("\0")
    const missing: string[] = []
    const nearFor = new Map<string, string>()
    let available = 0
    for (const ref of refs) {
      const [id, variant] = ref.split("#")
      const found = findListedModel(listed, id)
      if (!found) {
        missing.push(ref)
        const near = nearest(id, ids)
        if (near) nearFor.set(ref, near)
        continue
      }
      available++
      if (variant !== undefined && !(found.variants ?? []).some((item) => item.id === variant) && (userSet || ref === refs[0])) {
        const have = (found.variants ?? []).map((item) => item.id)
        warnings.push(
          `Tier "${tier}": looked up "${ref}"; ${found.providerID}/${found.id} has no variant "${variant}"${have.length ? ` (available variants: ${have.join(", ")})` : " (no variants listed)"}.`,
        )
      }
    }
    const missLine = (ref: string, extra = "") => {
      const near = nearFor.get(ref)
      const hint = near ? ` Did you mean ${near}?` : ""
      return `Tier "${tier}": looked up "${ref}"; not in the live model list (${listed.length} models; available: ${sample}).${hint}${extra}`
    }
    if (available === 0) {
      emptyTiers.push(tier)
      for (const ref of missing) warnings.push(missLine(ref))
      if (!missing.length) {
        warnings.push(
          `Tier "${tier}": none of the configured models are in the live model list (looked up: ${refs.join(", ")}; available: ${sample}).`,
        )
      }
      continue
    }
    // Near misses always warn (typo signal). User-set lists warn on every other miss.
    // Default lists stay quiet for absent fallbacks; only the missing first choice is noted.
    for (const ref of missing) {
      if (nearFor.has(ref)) warnings.push(missLine(ref))
    }
    const quiet = missing.filter((ref) => !nearFor.has(ref))
    if (userSet) {
      for (const ref of quiet) warnings.push(missLine(ref))
    } else if (quiet.includes(refs[0])) {
      warnings.push(
        `Tier "${tier}": looked up "${refs[0]}"; not in the live model list. The first available model in that tier will be used (available: ${sample}).`,
      )
    }
  }
  const emptyRequiredTiers = emptyTiers.filter((tier) => REQUIRED_TIERS.has(tier))
  return { warnings, emptyTiers, emptyRequiredTiers }
}

// Delegate targets and explicit allowlist ids that are absent from the live agent list.
// Soft only: warn once at startup (and on the first narrated route). Does not refuse the route.
// Comparison is case-insensitive so a casing mismatch does not false-positive; the configured id is still used at route time.
export function agentWarnings(cfg: Config, listed: readonly { id: string }[]) {
  const known = new Map<string, string>()
  for (const agent of listed) {
    if (!agent?.id) continue
    known.set(agent.id.toLowerCase(), agent.id)
  }
  const listedIds = [...known.values()].sort()
  const sample = availableSample(listedIds)
  const warnings: string[] = []
  const seen = new Set<string>()
  const builtins = builtinAgentIds()
  const check = (id: string, kind: "Mapped" | "Allowlisted") => {
    if (!id || seen.has(id)) return
    seen.add(id)
    if (builtins.has(id)) return
    if (known.has(id.toLowerCase())) return
    warnings.push(
      `${kind} agent "${id}" is not in the agent list (looked up id "${id}"; ${listedIds.length} agents; available: ${sample}). Check the id under .opencode/agents/ or opencode.jsonc.`,
    )
  }
  for (const entry of parseDelegate(cfg.delegate).values()) check(entry.agent, "Mapped")
  for (const id of cfg.allowAgents) check(id, "Allowlisted")
  return warnings
}

type Call = { sessionID: string; id?: string; input: unknown }

// What the plugin knows about a child session it started: enough to move it and to check it afterwards.
// `call` is the parent tool call, so the narration of this child can be attached to that result.
export type Job = {
  parent: string
  task: string
  label: string
  worktree?: string
  report?: string
  call?: string
  // Set when this instance tried to move the child and the move failed. Not written to a file.
  moveError?: string
}
export const REF = /Ref: (cos-[0-9a-f]{8})/

export type RouterCustoms = {
  // Allowlisted ids for `[agent/<name>]`. Mapped agents are always accepted from config.
  allow: readonly string[]
}

function labelHelp(cfg: Config, allow: readonly string[]) {
  const mapped = [...parseDelegate(cfg.delegate).keys()].map((key) => `[${key}]`)
  const pass = allow.length ? " [agent/<name>]" : ""
  const axes = cfg.reviewAxes ? " [review/standards] [review/spec]" : ""
  const impl = cfg.routing === "profile" ? " [impl]" : ""
  return `${[...Object.keys(ROUTES).map((k) => `[${k}]`), ...mapped].join(" ")}${impl}${axes}${pass}`
}

export function makeRouter(
  cfg: Config,
  store: Store,
  models: () => Promise<readonly Listed[]>,
  pending: Map<string, Job>,
  activity?: Map<string, string[]>,
  warnings: readonly string[] = [],
  customs: RouterCustoms = { allow: [] },
  sessionModel?: (sessionID: string) => Promise<string | undefined>,
) {
  const strong = new Map<string, number>()
  const delegates = parseDelegate(cfg.delegate)
  const allow = new Set([...cfg.allowAgents, ...customs.allow])
  let told = false
  let chiefUnread = false

  const pick = async (tier: string) => {
    const listed = await models()
    const missingVariants: string[] = []
    for (const [index, ref] of cfg.tiers[tier].entries()) {
      const [id, variant] = ref.split("#")
      const found = findListedModel(listed, id)
      if (!found) continue
      const known = variant === undefined || (found.variants ?? []).some((v) => v.id === variant)
      // A listed model without the requested variant is skipped. Dropping #variant would send a weaker base model.
      if (!known) {
        missingVariants.push(ref)
        continue
      }
      // Prefer the picker id OpenCode lists (alias), even when the tier entry named the underlying modelID.
      return { model: pickerRef(found, variant), index }
    }
    const ids = listed.map((model) => `${model.providerID}/${model.id}`).sort()
    const variantNote = missingVariants.length ? ` Missing variants: ${missingVariants.join(", ")}.` : ""
    throw new Error(
      `No model in tier "${tier}" is available.${variantNote} Tried: ${cfg.tiers[tier].join(", ")} (available: ${availableSample(ids)}).`,
    )
  }

  // Runs before every `subagent` call in the home repo. Rejects by throwing; otherwise rewrites the call.
  return async (event: Call) => {
    const input: Input = { ...(event.input as Input) }
    const match = /^\[([a-z][a-z0-9/-]*)\](?:\s+([A-Za-z0-9][\w.-]*))?/.exec(input.description ?? "")
    let label = match?.[1]
    const task = match?.[2] ?? ""
    const followUp = input.sessionID !== undefined
    let corrected = ""
    const reject = (message: string) => new Error(message)
    const relabel = (to: string) => {
      corrected = `${label} -> ${to}`
      input.description = input.description!.replace(`[${label}]`, `[${to}]`)
      label = to
    }
    // Drop any model the caller passed. Built-in / mapped tiers set one below; pass-through leaves the agent model.
    delete input.model
    // New delegations need a label. A follow-up may omit it to keep the child's model.
    if (label !== undefined || !followUp) {
      const pass = label ? /^agent\/([a-z][\w-]*)$/.exec(label) : null
      let mapped: DelegateEntry | undefined = label ? delegates.get(label) : undefined
      const axis = reviewAxisOf(label)
      if (axis && !cfg.reviewAxes)
        throw reject(`Start the description with one class label: ${labelHelp(cfg, [...allow])}. [escalate] needs a sessionID.`)
      if (cfg.reviewAxes && label === "review")
        throw reject(
          `features.reviewAxes is on. Send [review/standards] ${task || "<id>"} and [review/spec] ${task || "<id>"} instead of [review].`,
        )
      const builtin =
        label !== undefined &&
        (label in ROUTES || Boolean(axis && cfg.reviewAxes) || (cfg.routing === "profile" && label === "impl"))
      if (label === undefined || (label === "escalate" && !followUp) || (!builtin && !mapped && !pass))
        throw reject(`Start the description with one class label: ${labelHelp(cfg, [...allow])}. [escalate] needs a sessionID.`)
      if (pass && !allow.has(pass[1]))
        throw reject(`Agent "${pass[1]}" is not allowlisted. Add it to allowAgents, enable discoverAgents, or map it under delegate.`)

      // Resolve which agent runs, whether the worktree/brief gates apply, and which tier (if any) picks the model.
      const originalAgent = input.agent
      let kind = label!.split("/")[0]
      let work = kind === "impl" || kind === "review"
      let repair = kind === "impl" || label === "escalate"
      let tier: string | undefined = builtin ? (axis ? ROUTES.review : ROUTES[label!]) : undefined
      // Explicit map pin beats tier and the OpenCode agent model (validated fail-closed below).
      let pinnedModel: string | undefined
      const applyMapped = (entry: DelegateEntry | undefined, asBuiltin: boolean) => {
        mapped = entry
        if (entry) {
          input.agent = entry.agent
          work = entry.work
          pinnedModel = entry.model
          // Keep the mapped / built-in tier for stakes and task records; the pin still wins for the model.
          tier = entry.tier ?? (asBuiltin ? ROUTES[label!] : undefined)
          if (!asBuiltin) {
            kind = "custom"
            repair = entry.work
          }
          return
        }
        input.agent = originalAgent
        pinnedModel = undefined
        if (asBuiltin) tier = ROUTES[label!]
      }
      if (pass) {
        input.agent = pass[1]
        work = true
        repair = true
        tier = undefined
        kind = "agent"
      } else if (mapped) {
        applyMapped(mapped, builtin)
      }

      // The gate: code, not the caller, decides whether gathering is needed, on which tier, how complex the task is,
      // stakes, findings confirmation, and where the child runs.
      const gated =
        (cfg.sizing && (kind === "size" || kind === "gather" || kind === "impl")) ||
        (cfg.complexity && kind === "impl") ||
        ((cfg.briefs || cfg.worktrees) && work)
      if (gated && !task) throw reject(`Put the task id straight after the label, for example "[${label}] billing-fix-invoice short title".`)
      if (kind === "map" && !task)
        throw reject(`Put the repo name straight after the label, for example "[map] app".`)
      const recorded = task && kind !== "map" ? await loadTask(store, task) : undefined
      if (cfg.frontier && task && (kind === "impl" || kind === "review")) {
        const blocked = await frontierRefusal(store, task)
        if (blocked) throw reject(blocked)
      }
      const size = cfg.sizing && gated ? recorded?.size : undefined
      const rated = cfg.complexity && gated && (kind === "impl" || kind === "review") ? recorded?.complexity : undefined
      const notes: string[] = []
      let track: { ref: string; job: Job } | undefined
      let raised = ""
      let phaseRecord: string | undefined

      if (cfg.sizing && kind === "size")
        notes.push(`Task id: ${task}. Reply with the paths you read, what you found, and what you ruled out. Do not choose the repo, the size, or the next step.`)
      if (kind === "map") {
        const target = await resolveMapRepo(cfg, store.home, task)
        const cap = mapMaxLines(cfg)
        const wiki = (cfg.wikiPath ?? "wiki").replace(/\\/g, "/").replace(/\/$/, "") || "wiki"
        notes.push(
          `Repo: ${target.name} at ${target.path}. Survey its layout and entry points only. Produce a compact map (no code dumps), then call repo_map with repo "${target.name}" and that markdown (at most ${cap} lines; writes ${wiki}/maps/${target.name}.md). Do not choose the next step. A gather does not require this map.`,
        )
      }
      if (cfg.sizing && (kind === "gather" || kind === "impl") && !size && (cfg.lowNeedsSize || rated?.level !== "low"))
        throw reject(`No size recorded for ${task}. If you can name every file the task needs, call task_size yourself; otherwise send scout "[size] ${task}".`)
      if (kind === "gather" && size) {
        if (!size.gather)
          throw reject(`${task} is light (${loadLine(size)}). No gathering; ${cfg.complexity ? "call task_complexity, then send the worker" : "send the worker"}.`)
        if (label !== size.gather) {
          relabel(size.gather)
          applyMapped(delegates.get(label!), true)
        }
        notes.push(`Reply to the chief with the paths you read, what you found, and what you ruled out. Do not write a file. Do not choose the repo, the size, or the next step. Read: ${size.paths.join(", ")}`)
        const maps = await mapsForPaths(cfg, store.home, size.paths)
        if (maps.length)
          notes.push(
            `Navigation maps (read first for orientation only; not evidence): ${maps.map((m) => m.rel).join(", ")}. Use them to choose where to look, then read the task paths above for findings.`,
          )
      }
      if (kind === "impl" && cfg.routing === "profile" && label !== "impl") {
        relabel("impl")
        applyMapped(delegates.get(label!), true)
      }
      if (kind === "impl" && cfg.complexity && cfg.routing !== "profile") {
        if (!rated) throw reject(`No complexity recorded for ${task}. Call task_complexity with the task id and your answers.`)
        if (recorded?.stakes !== "low" && recorded?.stakes !== "high")
          throw reject(`No stakes recorded for ${task}. Call task_stakes with low or high.`)
        if (isSimpleSelfImpl(cfg, recorded)) {
          throw reject(
            `${task} is simple (complexity low, stakes low). Implement it yourself in the worktree; do not send a worker.`,
          )
        }
        if (label !== `impl/${rated.level}`) {
          relabel(`impl/${rated.level}`)
          applyMapped(delegates.get(label!), true)
        }
        if (cfg.seams && rated.level === "high" && seamsEmpty(recorded?.seams)) {
          throw reject(
            `No test seams recorded for ${task}. Call task_seams (or task_open with seams) with the public boundary a new test observes, then send [impl/high] again.`,
          )
        }
      }
      if (kind === "impl" && cfg.prototype && recorded?.complexity?.design_choice && !recorded.prototype?.trim()) {
        throw reject(
          `Design choice is still open for ${task}. Settle it in the grill and call task_complexity with design_choice false, or record the runnable answer with task_prototype, then send [impl] again.`,
        )
      }
      if (kind === "impl" && cfg.bugLoop && recorded?.kind === "bug" && !(await bugReproduced(store, recorded))) {
        throw reject(
          `Bug ${task} has no failing Done when command yet. Call task_verify so Done when fails, or run one Done when command and call task_bug_loop with that command, then send [impl] again.`,
        )
      }
      // Findings from a finished review stay pending until the chief confirms, clears, or marks them not reproduced.
      const axesStarted = Boolean(recorded?.reviewStandards || recorded?.reviewSpec || recorded?.status === "in-review")
      if (cfg.reviewAxes && repair && axesStarted && !reviewComplete(recorded))
        throw reject(
          `Review axes for ${task} are still open. Send the missing [review/standards] or [review/spec], then call task_findings before a repair [impl/*].`,
        )
      if (repair && recorded?.findings === "pending")
        throw reject(
          `Findings for ${task} are unconfirmed. Send scout "[lookup] ${task}" to re-read the cited paths (or run a cheap check), then call task_findings with confirmed and citations, not-reproduced, or none.`,
        )
      if (repair && recorded?.findings === "not-reproduced")
        throw reject(`Findings for ${task} were not reproduced. Do not escalate or repair from them. Call task_findings with none if the review path is clear.`)
// A failed post-worktree install blocks work until the chief fixes deps and re-runs task_worktree.
      if (work && cfg.installDeps && recorded?.install === "fail") {
        const cmd = recorded.installCommand ? ` (${recorded.installCommand})` : ""
        const detail = recorded.installDetail ? ` Last error: ${recorded.installDetail}` : ""
        throw reject(
          `Dependency install for ${task} failed${cmd}.${detail} Fix the install, then call task_worktree again so installDeps can retry before [impl/*] or [review].`,
        )
      }

      // Soft per-task budget: expensive labels only, after label correction, unless budget-ok is present.
      const overBudget = budgetBlocks({
        label,
        description: input.description,
        spend: recorded?.spend,
        budgetUsd: cfg.taskBudgetUsd,
        profileRouting: cfg.routing === "profile",
      })
      if (overBudget) throw reject(overBudget)
      // Strict model certification: refuse further routed work when the last run mismatched.
      if (
        cfg.strictActual === "refuse" &&
        recorded?.modelMatch === "mismatch" &&
        (work || kind === "escalate" || kind === "impl" || kind === "review")
      ) {
        throw reject(
          `Model mismatch for ${task}: requested ${recorded.model ?? "(none)"}, actual ${recorded.modelActual ?? "(unknown)"}. Fix the route or set models.strictActual to flag/off before continuing.`,
        )
      }
      if (work) {
        // The implementer must not review itself, so a review never reuses a session.
        if (kind === "review" && followUp)
          throw reject(
            axis
              ? `A review starts a fresh session. Send [review/${axis}] without a sessionID.`
              : "A review starts a fresh session. Send [review] without a sessionID.",
          )
        const job: Job = { parent: event.sessionID, task, label: label!, call: event.id }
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
          // Optional ## Phases on legacy briefs only: more than one open item means each [impl/*] must name one phase.
          // Prefer checklist tasks on the session brief over new phases.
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
        // A new child is tracked by a reference in its prompt, which the prompt hook picks up when the child starts.
        if (!followUp && mine.length) {
          track = { ref: `cos-${randomBytes(4).toString("hex")}`, job }
          notes.push(...mine, `Ref: ${track.ref}`)
        }
      }
      // Stakes is a third axis: high stakes must not stay on the cheap implement tier even when complexity is low.
      // Custom work with an explicit cheap tier is treated like implement for this raise.
      if (
        cfg.routing !== "profile" &&
        (kind === "impl" || (work && kind !== "review")) &&
        recorded?.stakes === "high" &&
        tier === "cheap"
      ) {
        raised = `cheap -> mid (high stakes)`
        tier = "mid"
      }
      // Optional review tier: prefer a configured independent stack when any of those models are live.
      let independence = ""
      if (cfg.routing !== "profile" && kind === "review" && (cfg.tiers.review?.length ?? 0) > 0) {
        const listed = await models()
        const live = cfg.tiers.review.some((ref) => {
          const [id, variant] = ref.split("#")
          const found = findListedModel(listed, id)
          if (!found) return false
          return variant === undefined || (found.variants ?? []).some((item) => item.id === variant)
        })
        if (live) tier = "review"
        else independence = "Review tier has no live models; using strong (independence unverified)"
      }
      let pickedModel: string | undefined
      let profileUsed = ""
      // User-defined routes: tag narration and the child title with mapped / pass-through + resolved id.
      const routeKind: "mapped" | "pass-through" | undefined = pass ? "pass-through" : mapped ? "mapped" : undefined
      if (!followUp && routeKind) input.description = titleWithAgent(input.description, input.agent, routeKind)
      // Precedence: explicit map model > tier list > OpenCode agent model.
      if (pinnedModel) {
        const listed = await models()
        const [id, variant] = pinnedModel.split("#")
        const found = findListedModel(listed, id)
        if (!found) {
          const ids = listed.map((model) => `${model.providerID}/${model.id}`).sort()
          throw reject(
            `Mapped model "${pinnedModel}" is not in the model list (looked up "${pinnedModel}"; available: ${availableSample(ids)}).`,
          )
        }
        if (variant !== undefined && !(found.variants ?? []).some((item) => item.id === variant)) {
          const have = (found.variants ?? []).map((item) => item.id)
          throw reject(
            `Mapped model "${id}" has no variant "${variant}"${have.length ? ` (available: ${have.join(", ")})` : ""}.`,
          )
        }
        pickedModel = pickerRef(found, variant)
        input.model = pickedModel
        if (!followUp) input.description = titleWithModel(input.description, pickedModel)
      } else if (cfg.routing === "profile" && !pass) {
        const advance = kind === "impl" || label === "escalate"
        const before = recorded?.routeProfile && cfg.profiles[recorded.routeProfile] ? recorded.routeProfile : cfg.profile
        let profileName: string
        try {
          profileName = nextProfile(cfg, recorded, advance)
        } catch (error) {
          throw reject(error instanceof Error ? error.message : String(error))
        }
        profileUsed = profileName
        const advanced = advance && recorded?.verify === "fail" && !recorded.profileAdvanced && profileName !== before
        if (sessionModel && event.sessionID) {
          const actual = await sessionModel(event.sessionID)
          if (actual) {
            const listed = listedModelIndex(await models())
            const chief = cfg.profiles[profileName]?.chief
            if (chief && compareModels(chief, actual, listed) === "mismatch")
              throw reject(
                `Chief model mismatch. Profile "${profileName}" expects ${chief}, and this session is ${actual}. Switch the session model, change models.profile, or set models.routing to "tiers".`,
              )
          } else if (!chiefUnread) {
            chiefUnread = true
            console.warn(
              "opencode-chief-of-staff: the chief session model is not available, so the profile chief model was not checked.",
            )
          }
        }
        const role = roleForLabel(label ?? "")
        const profile = cfg.profiles[profileName]
        if (role && profile) {
          const last = cfg.profileOrder[cfg.profileOrder.length - 1]
          if (
            cfg.maxStrongPerSession > 0 &&
            profileName === last &&
            (kind === "impl" || label === "escalate")
          ) {
            const used = strong.get(event.sessionID) ?? 0
            if (used >= cfg.maxStrongPerSession)
              throw reject(`Profile limit of ${cfg.maxStrongPerSession} reached for this session. Ask the user before using it again.`)
            strong.set(event.sessionID, used + 1)
          }
          pickedModel = resolveProfileModel(await models(), profileModelRef(profile, role))
          input.model = pickedModel
          tier = role
          if (!followUp) input.description = titleWithModel(input.description, pickedModel)
          if (role === "reviewer") {
            const worker = resolveProfileModel(await models(), profile.worker)
            if (worker.split("#")[0] === pickedModel.split("#")[0])
              independence = "Reviewer model matches the worker model (independence unverified)"
          }
          if (task && (kind === "impl" || kind === "review" || label === "escalate"))
            await upsertTask(store, task, {
              routeProfile: profileName,
              ...(advanced ? { profileAdvanced: true } : {}),
            })
        }
      } else if (tier) {
        if (tier === "strong" && cfg.maxStrongPerSession > 0) {
          const used = strong.get(event.sessionID) ?? 0
          if (used >= cfg.maxStrongPerSession)
            throw reject(`Strong-tier limit of ${cfg.maxStrongPerSession} reached for this session. Ask the user before using it again.`)
          strong.set(event.sessionID, used + 1)
        }
        const picked = await pick(tier)
        pickedModel = picked.model
        input.model = picked.model
        // New children only: follow-ups keep the existing session title.
        if (!followUp) input.description = titleWithModel(input.description, picked.model)
      }
      if (track) pending.set(track.ref, track.job)
      input.prompt = (input.prompt ?? "") + notes.map((note) => `\n\n${note}`).join("")
      const noteParts = [
        corrected && `Corrected ${corrected}.`,
        raised && `Raised ${raised}.`,
        independence && `${independence}.`,
      ].filter(Boolean)
      const correctedNote = noteParts.length ? ` ${noteParts.join(" ")}` : ""
      const routeNote = [corrected, raised, independence].filter(Boolean).join("; ")
      if (task && kind !== "map") {
        await upsertTask(store, task, {
          ...(tier ? { tier } : {}),
          ...(pickedModel ? { model: pickedModel } : {}),
          agent: input.agent,
          corrected: routeNote || undefined,
          ...(phaseRecord ? { phase: phaseRecord } : {}),
        })
      }
      const namedTask = task && (/^(size|gather|impl|review|map)/.test(String(label)) || String(label).startsWith("agent/") || Boolean(mapped))
        ? ` ${task}`
        : ""
      if (!told && warnings.length) {
        told = true
        remember(activity, event.id, warnings.join(" "))
      }
      const via = pinnedModel && pickedModel
        ? `on pinned model (${pickedModel})`
        : cfg.routing === "profile" && pickedModel
          ? `on profile ${profileUsed || cfg.profile} (${pickedModel})`
          : pickedModel && tier
            ? `on ${tier} (${pickedModel})`
            : "on its agent model"
      const agentTag = routeKind ? ` (${routeKind})` : ""
      remember(activity, event.id, `Routed [${label}]${namedTask} via ${input.agent}${agentTag} ${via}.${correctedNote}`)
    } else {
      if (!told && warnings.length) {
        told = true
        remember(activity, event.id, warnings.join(" "))
      }
      remember(activity, event.id, `Continued ${input.agent} on its current model.`)
    }
    event.input = input
  }
}

function remember(activity: Map<string, string[]> | undefined, id: string | undefined, line: string) {
  if (!activity || !id) return
  const lines = activity.get(id) ?? []
  lines.push(line)
  activity.set(id, lines)
}
