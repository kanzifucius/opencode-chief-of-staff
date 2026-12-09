// Router + context hand-off from a session brief task slice, with legacy fallback.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { fullHost } from "./harness.mjs"

test("session-bound task gates and prompts from the checklist slice", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await h.briefEnsure({ title: "Route sprint", session: "ses_route" })
  await h.open({
    title: "Fix tax",
    task: "fix-tax",
    session: "ses_route",
    doneWhen: "`npm test`",
    ac: "WHEN tax is computed, the service SHALL round half-up.",
  })
  const raw = await readFile(h.state("sessions/ses_route.md"), "utf8")
  await h.putState(
    "sessions/ses_route.md",
    raw
      .replace(/^Goal:.*$/m, "Goal: correct tax rounding")
      .replace(/^Scope:.*$/m, "Scope: tax helpers only"),
  )

  const sent = await h.delegate("worker", "[impl/low] fix-tax x")
  assert.match(sent.prompt, /Session brief: .*sessions\/ses_route\.md; Task: `fix-tax`/)
  assert.match(sent.prompt, /AC: WHEN tax is computed/)
  assert.doesNotMatch(sent.prompt, /Brief: .*briefs\/fix-tax/)

  const child = await h.start(sent)
  const event = {
    sessionID: child,
    agent: "worker",
    system: [{ type: "text", text: "base" }],
    messages: [],
    tools: { write: {}, read: {} },
    options: {},
  }
  await h.at.hooks.context(event)
  const note = event.system.at(-1)?.text ?? ""
  assert.match(note, /Session brief: .*sessions\/ses_route\.md; Task: `fix-tax`/)
  assert.match(note, /Goal: correct tax rounding/)
  assert.match(note, /Done when: `npm test`/)
  assert.match(note, /AC: WHEN tax is computed/)
})

test("legacy brief path still gates when brief_session is absent", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await h.open({ title: "Legacy route", task: "legacy-route" })
  await assert.rejects(h.delegate("worker", "[impl/low] legacy-route x"), /No brief for legacy-route/)
  await h.brief("legacy-route", "# legacy-route\nGoal: x\nScope: x\nDone when: `npm test`\n")
  const sent = await h.delegate("worker", "[impl/low] legacy-route x")
  assert.match(sent.prompt, /Brief: .*briefs\/legacy-route\.md/)
})

test("incomplete session entry is refused with a clear gap message", async () => {
  const h = await fullHost({ sizing: false, complexity: false, worktrees: false, areas: false, cloneMissing: false })
  await h.briefEnsure({ title: "Thin", session: "ses_thin" })
  await h.open({ title: "Thin task", task: "thin-task", session: "ses_thin" })
  await assert.rejects(
    h.delegate("worker", "[impl/low] thin-task x"),
    /incomplete|Done when/,
  )
})
