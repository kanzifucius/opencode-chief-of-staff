// Per-task spend: session cost/tokens from the host, upserted onto the task file.
// Soft budget gates expensive labels; no routing log and no SQLite.

export type TokenTotals = {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

export type SessionSpend = {
  cost: number
  tokens: TokenTotals
}

export type TaskSpend = {
  // USD total across child sessions attributed to this task.
  cost: number
  tokens: TokenTotals
  // Absolute session totals keyed by session id, so re-idle replaces rather than double-counts.
  sessions: Record<string, SessionSpend>
}

export const EMPTY_TOKENS: TokenTotals = {
  input: 0,
  output: 0,
  reasoning: 0,
  cache: { read: 0, write: 0 },
}

export function emptySpend(): TaskSpend {
  return { cost: 0, tokens: { ...EMPTY_TOKENS, cache: { read: 0, write: 0 } }, sessions: {} }
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

export function tokensOf(raw: unknown): TokenTotals | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const t = raw as Record<string, unknown>
  const cache = t.cache && typeof t.cache === "object" ? (t.cache as Record<string, unknown>) : {}
  return {
    input: num(t.input),
    output: num(t.output),
    reasoning: num(t.reasoning),
    cache: { read: num(cache.read), write: num(cache.write) },
  }
}

export function spendOf(raw: unknown): TaskSpend | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const value = raw as Record<string, unknown>
  const sessionsRaw = value.sessions
  const sessions: Record<string, SessionSpend> = {}
  if (sessionsRaw && typeof sessionsRaw === "object") {
    for (const [id, entry] of Object.entries(sessionsRaw as Record<string, unknown>)) {
      if (!id || !entry || typeof entry !== "object") continue
      const row = entry as Record<string, unknown>
      const tokens = tokensOf(row.tokens) ?? { ...EMPTY_TOKENS, cache: { read: 0, write: 0 } }
      sessions[id] = { cost: num(row.cost), tokens }
    }
  }
  const tokens = tokensOf(value.tokens) ?? sumTokens(sessions)
  const cost = value.cost !== undefined ? num(value.cost) : sumCost(sessions)
  return { cost, tokens, sessions }
}

function sumCost(sessions: Record<string, SessionSpend>) {
  return Object.values(sessions).reduce((total, row) => total + row.cost, 0)
}

function sumTokens(sessions: Record<string, SessionSpend>): TokenTotals {
  const out: TokenTotals = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  for (const row of Object.values(sessions)) {
    out.input += row.tokens.input
    out.output += row.tokens.output
    out.reasoning += row.tokens.reasoning
    out.cache.read += row.tokens.cache.read
    out.cache.write += row.tokens.cache.write
  }
  return out
}

// Read cost/tokens from a session.get result (or a TUI-style cost helper return).
// A partial observation replaces only the counters the host supplied.
export function sessionSpendFrom(info: unknown, previous?: SessionSpend): SessionSpend | undefined {
  if (info === undefined || info === null) return undefined
  if (typeof info === "number") {
    if (!Number.isFinite(info) || info < 0) return undefined
    return { cost: info, tokens: previous?.tokens ?? emptySpend().tokens }
  }
  if (typeof info !== "object") return undefined
  const root = info as Record<string, unknown>
  // Some client wrappers nest Session.Info under `data`.
  const body = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : root
  const raw = body.tokens as Partial<TokenTotals> | undefined
  if (body.cost == null && !raw) return undefined
  const prior = previous?.tokens ?? EMPTY_TOKENS
  const tokens = tokensOf({
    input: raw?.input ?? prior.input,
    output: raw?.output ?? prior.output,
    reasoning: raw?.reasoning ?? prior.reasoning,
    cache: { read: raw?.cache?.read ?? prior.cache.read, write: raw?.cache?.write ?? prior.cache.write },
  })!
  return { cost: num(body.cost ?? previous?.cost), tokens }
}

// Replace one session's contribution and recompute cumulative totals.
export function upsertSessionSpend(before: TaskSpend | undefined, sessionID: string, next: SessionSpend): TaskSpend {
  const base = before ?? emptySpend()
  const sessions = { ...base.sessions, [sessionID]: { cost: next.cost, tokens: { ...next.tokens, cache: { ...next.tokens.cache } } } }
  return {
    sessions,
    cost: sumCost(sessions),
    tokens: sumTokens(sessions),
  }
}

export function formatSpend(spend: TaskSpend) {
  const t = spend.tokens
  const total = t.input + t.output + t.reasoning + t.cache.read + t.cache.write
  return `cost=$${spend.cost.toFixed(4)} tokens=${total} (in=${t.input} out=${t.output})`
}

// Soft budget: block implement labels and [escalate] once cumulative USD exceeds the limit,
// unless the description includes the word budget-ok (user override).
export function budgetBlocks(opts: {
  label: string | undefined
  description: string | undefined
  spend: TaskSpend | undefined
  budgetUsd: number
}): string | undefined {
  const limit = opts.budgetUsd
  if (!(limit > 0)) return undefined
  const label = opts.label ?? ""
  const expensive = label === "impl" || label.startsWith("impl/") || label === "escalate"
  if (!expensive) return undefined
  const spent = opts.spend?.cost ?? 0
  if (spent <= limit) return undefined
  if (/\bbudget-ok\b/i.test(opts.description ?? "")) return undefined
  return (
    `Task spend $${spent.toFixed(4)} exceeds the soft budget of $${limit.toFixed(4)}. ` +
    `Ask the user before further [${opts.label}], then include the word budget-ok in the description to override.`
  )
}
