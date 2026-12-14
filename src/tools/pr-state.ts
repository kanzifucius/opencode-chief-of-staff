import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { forgeOf, type PrRun, type PrRunner } from "./pr.ts"

const runFile = promisify(execFile)

export type PrMerge =
  | { kind: "merged" }
  | { kind: "open" }
  | { kind: "closed" }
  | { kind: "unchecked"; reason: string }

export type PrLookup = (input: {
  url?: string
  number?: number
  cwd: string
  origin: string
}) => Promise<PrMerge>

export type PrLookupOptions = {
  run?: PrRunner
  which?: (command: string) => Promise<string | undefined>
}

function defaultRun(command: string, args: readonly string[], cwd: string): Promise<PrRun> {
  return runFile(command, [...args], { cwd, encoding: "utf8", maxBuffer: 2_000_000 })
    .then((result) => ({ code: 0, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") }))
    .catch((error: { code?: number; stdout?: string; stderr?: string; message?: string }) => ({
      code: typeof error.code === "number" ? error.code : 1,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? error.message ?? ""),
    }))
}

async function defaultWhich(command: string) {
  const result = await defaultRun(process.platform === "win32" ? "where" : "which", [command], process.cwd())
  if (result.code !== 0) return undefined
  const line = result.stdout.trim().split(/\r?\n/).find(Boolean)
  return line || undefined
}

function prLabel(url: string | undefined, number: number | undefined) {
  if (url?.trim()) return url.trim()
  if (number !== undefined) return `PR ${number}`
  return "the recorded pull request"
}

function numberFromUrl(url: string) {
  const match = /\/(?:pull|pullrequest|merge_requests)\/(\d+)\s*$/.exec(url.trim())
  return match ? Number(match[1]) : undefined
}

function failReason(result: PrRun) {
  return (result.stderr || result.stdout || `exit ${result.code}`).trim().split(/\r?\n/).find(Boolean) || `exit ${result.code}`
}

export function mergeStateFromGh(stdout: string): PrMerge {
  try {
    const parsed = JSON.parse(stdout) as { state?: string; mergedAt?: string | null }
    const state = String(parsed.state ?? "").toUpperCase()
    if (state === "MERGED" || (parsed.mergedAt && String(parsed.mergedAt).trim())) return { kind: "merged" }
    if (state === "OPEN") return { kind: "open" }
    if (state === "CLOSED") return { kind: "closed" }
    return { kind: "unchecked", reason: state ? `gh reported state ${state}` : "gh returned no pull request state" }
  } catch {
    return { kind: "unchecked", reason: "gh returned a pull request payload that was not JSON" }
  }
}

export function mergeStateFromAz(stdout: string): PrMerge {
  try {
    const parsed = JSON.parse(stdout) as { status?: string }
    const status = String(parsed.status ?? "").toLowerCase()
    if (status === "completed") return { kind: "merged" }
    if (status === "active") return { kind: "open" }
    if (status === "abandoned") return { kind: "closed" }
    return { kind: "unchecked", reason: status ? `az reported status ${status}` : "az returned no pull request status" }
  } catch {
    return { kind: "unchecked", reason: "az returned a pull request payload that was not JSON" }
  }
}

export function mergeStateFromGlab(stdout: string): PrMerge {
  try {
    const parsed = JSON.parse(stdout) as { state?: string; merged_at?: string | null }
    const state = String(parsed.state ?? "").toLowerCase()
    if (state === "merged" || (parsed.merged_at && String(parsed.merged_at).trim())) return { kind: "merged" }
    if (state === "opened" || state === "open") return { kind: "open" }
    if (state === "closed") return { kind: "closed" }
    return { kind: "unchecked", reason: state ? `glab reported state ${state}` : "glab returned no merge request state" }
  } catch {
    return { kind: "unchecked", reason: "glab returned a merge request payload that was not JSON" }
  }
}

async function viewWith(
  tool: "gh" | "az" | "glab",
  bin: string,
  run: PrRunner,
  cwd: string,
  target: string,
  number: number | undefined,
): Promise<PrMerge> {
  switch (tool) {
    case "gh": {
      const seen = await run(bin, ["pr", "view", target, "--json", "state,mergedAt"], cwd)
      if (seen.code !== 0) return { kind: "unchecked", reason: `gh pr view failed: ${failReason(seen)}` }
      return mergeStateFromGh(seen.stdout)
    }
    case "az": {
      if (number === undefined) return { kind: "unchecked", reason: "the recorded Azure pull request has no number" }
      const seen = await run(bin, ["repos", "pr", "show", "--id", String(number), "--detect", "true", "--output", "json"], cwd)
      if (seen.code !== 0) return { kind: "unchecked", reason: `az repos pr show failed: ${failReason(seen)}` }
      return mergeStateFromAz(seen.stdout)
    }
    case "glab": {
      if (number === undefined) return { kind: "unchecked", reason: "the recorded GitLab merge request has no number" }
      const seen = await run(bin, ["mr", "view", String(number), "--output", "json"], cwd)
      if (seen.code !== 0) return { kind: "unchecked", reason: `glab mr view failed: ${failReason(seen)}` }
      return mergeStateFromGlab(seen.stdout)
    }
    default: {
      const never: never = tool
      return never
    }
  }
}

export async function lookupPrMerge(
  input: { url?: string; number?: number; cwd: string; origin: string },
  options: PrLookupOptions = {},
): Promise<PrMerge> {
  const url = input.url?.trim() || undefined
  const number = input.number ?? (url ? numberFromUrl(url) : undefined)
  if (!url && number === undefined) {
    return { kind: "unchecked", reason: "the task has no pull request URL or number" }
  }
  const forge = forgeOf(url || input.origin)
  const run = options.run ?? defaultRun
  const which = options.which ?? defaultWhich
  const order: Array<"gh" | "az" | "glab"> =
    forge === "azure" ? ["az", "gh", "glab"] : forge === "gitlab" ? ["glab", "gh", "az"] : ["gh", "az", "glab"]
  const target = url || String(number)
  const misses: string[] = []
  for (const tool of order) {
    const bin = await which(tool)
    if (!bin) {
      misses.push(`${tool} is not on the path`)
      continue
    }
    const state = await viewWith(tool, bin, run, input.cwd, target, number)
    if (state.kind !== "unchecked") return state
    misses.push(state.reason)
  }
  return {
    kind: "unchecked",
    reason: misses[0] || `no pull request tool could check ${prLabel(url, number)}`,
  }
}

export function recordedPrLabel(url: string | undefined, number: number | undefined) {
  return prLabel(url, number)
}
