// Argument handling for /chief subcommands: quote-aware tokenising, validation against a
// declared spec, and id resolution (exact, then unique prefix). Nothing here touches the store.

export type ArgKind = "task" | "session" | "enum" | "flag" | "text"

export type ArgSpec = {
  name: string
  kind: ArgKind
  required?: boolean
  /** Valid values for an `enum`. */
  values?: readonly string[]
  /** Extra spellings accepted for an `enum`, mapped to a canonical value. */
  aliases?: Readonly<Record<string, string>>
  /** Where a `task` id is looked up: live tasks only, or live and archived. Defaults to any. */
  source?: "live" | "any"
}

export type ArgValues = Record<string, string | boolean | undefined>

/** Split on whitespace, keeping single- or double-quoted runs together (quotes are dropped). */
export function tokenise(text: unknown): string[] {
  const tokens: string[] = []
  let current = ""
  let quote: string | undefined
  let started = false
  for (const char of String(text ?? "")) {
    if (quote) {
      if (char === quote) quote = undefined
      else current += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started || current) tokens.push(current)
      current = ""
      started = false
    } else {
      current += char
    }
  }
  if (started || current) tokens.push(current)
  return tokens
}

const isFlagToken = (token: string, name: string) => {
  const lower = token.toLowerCase()
  return lower === name || lower === `--${name}` || lower === `${name}=yes` || lower === `${name}=true` || lower === `--${name}=true`
}

const placeholder = (arg: ArgSpec) => {
  const body = arg.kind === "enum" ? (arg.values ?? []).join("|") : arg.kind === "task" ? "task-id" : arg.kind === "session" ? "session" : arg.kind === "text" ? `${arg.name}…` : arg.name
  return arg.required ? `<${body}>` : `[${body}]`
}

/** Usage line for a subcommand, built from its args. */
export function usageOf(name: string, args: readonly ArgSpec[]) {
  return ["/chief", name, ...args.map(placeholder)].join(" ")
}

export type ParsedArgs =
  | { ok: true; values: ArgValues; missing: ArgSpec[] }
  | { ok: false; error: string }

/**
 * Check tokens against the spec. A missing required `task` or `session` is returned in `missing`
 * so the caller can offer a pick list; every other fault is an error that explains the usage.
 */
export function parseArgs(name: string, args: readonly ArgSpec[], tokens: readonly string[]): ParsedArgs {
  const usage = usageOf(name, args)
  const fail = (problem: string, choices?: string): ParsedArgs => ({
    ok: false,
    error: [`Usage: ${usage}`, problem, ...(choices ? [choices] : []), `Nothing ran. Fix the argument and run \`/chief ${name}\` again.`].join("\n"),
  })
  const values: ArgValues = {}
  const positional = args.filter((arg) => arg.kind !== "flag" && arg.kind !== "text")
  const flags = args.filter((arg) => arg.kind === "flag")
  const text = args.find((arg) => arg.kind === "text")
  const rest: string[] = []
  let next = 0
  for (const token of tokens) {
    const flag = flags.find((arg) => isFlagToken(token, arg.name))
    if (flag) {
      values[flag.name] = true
      continue
    }
    if (next < positional.length) {
      const arg = positional[next]
      if (token.startsWith("-") && arg.kind !== "text") return fail(`Unknown option \`${token}\`.`, flags.length ? `Options: ${flags.map((item) => item.name).join(", ")}.` : "This subcommand takes no options.")
      next += 1
      if (arg.kind === "enum") {
        const lower = token.toLowerCase()
        const value = arg.values?.find((item) => item === lower) ?? arg.aliases?.[lower]
        if (!value) return fail(`\`${token}\` is not a valid ${arg.name}.`, `Valid ${arg.name}s: ${(arg.values ?? []).join(", ")}.`)
        values[arg.name] = value
      } else {
        values[arg.name] = token
      }
      continue
    }
    if (text) {
      rest.push(token)
      continue
    }
    if (token.startsWith("-")) return fail(`Unknown option \`${token}\`.`, flags.length ? `Options: ${flags.map((item) => item.name).join(", ")}.` : "This subcommand takes no options.")
    return fail(`Unexpected argument \`${token}\`.`)
  }
  if (text && rest.length) values[text.name] = rest.join(" ").replace(/^outcome=/i, "").trim() || undefined
  const missing = positional.filter((arg) => arg.required && values[arg.name] === undefined)
  const blocked = missing.find((arg) => arg.kind === "enum")
  if (blocked) return fail(`Missing ${blocked.name}.`, `Valid ${blocked.name}s: ${(blocked.values ?? []).join(", ")}.`)
  return { ok: true, values, missing }
}

export type RefEntry = { id: string; aliases?: readonly string[] }

export type Resolved = { ok: true; id: string } | { ok: false; message: string }

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const held = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = held
    }
  }
  return row[b.length]
}

const label = (entry: RefEntry) => entry.aliases?.[0] ?? entry.id

/**
 * Resolve a typed reference: exact match on an id or alias first, then a unique prefix.
 * An unknown reference suggests the closest ids; an ambiguous prefix lists the candidates.
 */
export function resolveRef(noun: "task" | "session", input: string, entries: readonly RefEntry[]): Resolved {
  const ref = input.trim()
  const lower = ref.toLowerCase()
  const names = (entry: RefEntry) => [entry.id, ...(entry.aliases ?? [])].map((name) => name.toLowerCase())
  const exact = entries.filter((entry) => names(entry).includes(lower))
  if (exact.length === 1) return { ok: true, id: exact[0].id }
  const prefixed = exact.length ? exact : entries.filter((entry) => lower && names(entry).some((name) => name.startsWith(lower)))
  if (prefixed.length === 1) return { ok: true, id: prefixed[0].id }
  if (prefixed.length > 1) {
    const shown = prefixed.slice(0, 8).map((entry) => `\`${label(entry)}\``).join(", ")
    return { ok: false, message: `\`${ref}\` matches ${prefixed.length} ${noun}s: ${shown}${prefixed.length > 8 ? ", …" : ""}. Use a longer prefix or the full id.` }
  }
  const ranked = entries
    .map((entry) => ({ entry, score: Math.min(...names(entry).map((name) => distance(lower, name))) }))
    .filter((item) => item.score <= Math.max(3, Math.floor(lower.length / 2)))
    .sort((a, b) => a.score - b.score || label(a.entry).localeCompare(label(b.entry)))
    .slice(0, 3)
  if (ranked.length) return { ok: false, message: `No ${noun} \`${ref}\`; did you mean ${ranked.map((item) => `\`${label(item.entry)}\``).join(", ")}?` }
  return { ok: false, message: entries.length ? `No ${noun} \`${ref}\`. Known ${noun}s: ${entries.slice(0, 5).map((entry) => `\`${label(entry)}\``).join(", ")}${entries.length > 5 ? ", …" : ""}.` : `No ${noun} \`${ref}\`, and no ${noun}s exist yet.` }
}
