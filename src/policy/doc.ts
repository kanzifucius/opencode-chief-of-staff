// Doc readiness shared by the board, task_open, routing, and the chief prompt.
// This module imports nothing from the board or from init.

// The lines a session must show. A missing one is named at the top of the session screen
// and refuses [impl/*] / [review] in the router.
export const DOC_HEADINGS = ["Problem", "Solution", "Done when"] as const

// A Done when: line must name something runnable — not a bare claim like "true" or "done".
const RUNNABLE =
  /`[^`]+`|\b(?:npm|pnpm|yarn|bunx?|npx|make|cargo|pytest|vitest|jest|deno|mvn|gradle|dotnet|tox|rake|bazel|cmake|just|task|go)\b|(?:^|\s)(?:\.\/|bin\/|scripts\/)\S+/i

/** Exact accepted form shown in gate / board errors when Done when is missing or not runnable. */
export const DONE_WHEN_ACCEPTED_FORMAT =
  "Done when: `npm test` (backtick a command), or Done when: npm test (name a runner such as npm/pnpm/yarn/bun/npx/make/cargo/pytest/vitest/jest/go), or a path under ./ bin/ or scripts/"

export function doneWhenRunnable(line: string) {
  return RUNNABLE.test(line.trim())
}

// An area entry's `checks:` command as a Done when line the validator accepts (backticked when needed).
export function doneWhenFromChecks(checks: string | undefined) {
  const line = stripDoneWhenPrefix((checks ?? "").replace(/\s+/g, " "))
  if (!line) return undefined
  if (doneWhenRunnable(line)) return line
  const quoted = `\`${line.replace(/`/g, "'")}\``
  return doneWhenRunnable(quoted) ? quoted : undefined
}

// task_open stores the check text. Renderers add one `Done when:` prefix.
export function stripDoneWhenPrefix(value: string) {
  return value.replace(/^(?:done when:\s*)+/i, "").trim()
}

// Missing or blank Problem / Solution / Done when, or a Done when that names no runnable check.
export function docGaps(text: string | undefined): string[] {
  const gaps: string[] = []
  for (const heading of DOC_HEADINGS) {
    if (!text || !new RegExp(`^${heading}:`, "im").test(text)) {
      gaps.push(heading)
      continue
    }
    // A bare `Problem:` / `Solution:` line (fresh session_start) is not filled in.
    if (heading === "Problem" || heading === "Solution") {
      const body = new RegExp(`^${heading}:[ \\t]*(.*)$`, "im").exec(text)?.[1]?.trim() ?? ""
      if (!body) gaps.push(heading)
    }
  }
  if (gaps.includes("Done when") || !text) return gaps
  // Same-line whitespace only after the colon (do not let `\s*` eat the next heading).
  const body = /^Done when:[ \t]*(.*)$/im.exec(text)?.[1]?.trim() ?? ""
  if (!body || !doneWhenRunnable(body)) {
    gaps.push(`Done when (accepted form: ${DONE_WHEN_ACCEPTED_FORMAT})`)
  }
  return gaps
}
