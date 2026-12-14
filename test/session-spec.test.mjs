// features.spec: second task_open needs a spec with at least one seam.
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { test } from "node:test"
import { resolveConfig } from "../src/config/resolve.ts"
import { fullHost } from "./harness.mjs"

const OPEN = {
  doneWhen: "`npm test`",
  ac: "WHEN opened, the task SHALL exist.",
}

const SPEC = {
  problem: "Invoices round the wrong way.",
  solution: "Round half away from zero at the invoice total.",
  implementation: "Keep the existing money helper.",
  testing: "Check the rounded total through the invoice command.",
  outOfScope: "Tax tables stay as they are.",
  seams: "invoice total",
}

test("features.spec defaults on, explicit false wins, and a flat spec key is ignored", () => {
  assert.equal(resolveConfig({}).spec, true)
  assert.equal(resolveConfig({ features: { spec: false } }).spec, false)
  assert.equal(resolveConfig({ features: { spec: true } }).spec, true)
  assert.equal(resolveConfig({ spec: false }).spec, true)
  assert.equal(resolveConfig({ features: { spec: null } }).spec, true)
})

test("spec_write is registered only when features.spec is on", async () => {
  const off = await fullHost({ features: { spec: false } })
  assert.equal(off.tools.spec_write, undefined)
  assert.doesNotMatch(off.agents.chief.system, /A single known fix does not need a spec/)
  const on = await fullHost({ features: { spec: true } })
  assert.equal(typeof on.tools.spec_write.execute, "function")
  assert.match(on.agents.chief.system, /A single known fix does not need a spec/)
  assert.match(on.agents.chief.system, /spec_write` before the second `task_open`/)
  assert.doesNotMatch(on.tools.spec_write.description, /git /)
})

test("with the flag off, a second task opens without a spec", async () => {
  const h = await fullHost({ features: { spec: false } })
  await h.briefEnsure({ title: "Flag off", session: "ses_spec_off" })
  const first = await h.open({ title: "First", task: "spec-off-one", session: "ses_spec_off", ...OPEN })
  const second = await h.open({ title: "Second", task: "spec-off-two", session: "ses_spec_off", ...OPEN })
  assert.match(first, /Opened spec-off-one/)
  assert.match(second, /Opened spec-off-two/)
})

test("with the flag on, the first task opens and the second refuses without a spec", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Needs spec", session: "ses_spec" })
  const first = await h.open({ title: "First", task: "spec-one", session: "ses_spec", ...OPEN })
  assert.match(first, /Opened spec-one/)
  await assert.rejects(
    () => h.open({ title: "Second", task: "spec-two", session: "ses_spec", ...OPEN }),
    /Missing spec .*sessions\/ses_spec\/spec\.md/,
  )
})

test("spec_write quotes brief decisions and task seams, then the second task opens", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "Write spec", session: "ses_write" })
  await h.briefDecide({
    session: "ses_write",
    question: "Which rounding",
    answer: "half away from zero",
    date: "2026-12-12",
  })
  await h.open({
    title: "First",
    task: "spec-write-one",
    session: "ses_write",
    seams: "invoice total",
    ...OPEN,
  })
  const out = await h.specWrite({ ...SPEC, seams: undefined, session: "ses_write" })
  assert.match(out, /sessions\/ses_write\/spec\.md/)
  const spec = await readFile(await h.located("sessions/ses_write.spec.md"), "utf8")
  assert.match(spec, /^## Problem$/m)
  assert.match(spec, /^## Solution$/m)
  assert.match(spec, /^## Implementation decisions$/m)
  assert.match(spec, /D1: Which rounding\. half away from zero\. 2026-12-12\./)
  assert.match(spec, /^## Testing decisions$/m)
  assert.match(spec, /^Seam: invoice total$/m)
  assert.match(spec, /^## Out of scope$/m)
  const brief = await readFile(await h.located("sessions/ses_write.md"), "utf8")
  assert.match(brief, /Spec: .*sessions\/ses_write\/spec\.md/)
  await assert.rejects(
    () => h.open({ title: "Second", task: "spec-write-two", session: "ses_write", ...OPEN }),
    /no approved ticket draft/,
  )
  await h.ticketDraft({
    session: "ses_write",
    tickets: [
      { title: "First", delivers: "the first slice" },
      { title: "Second", delivers: "the second slice" },
    ],
  })
  await h.ticketApprove({ session: "ses_write" })
  const second = await h.open({ title: "Second", task: "spec-write-two", session: "ses_write", ...OPEN })
  assert.match(second, /Opened spec-write-two/)
  const resumed = await h.briefResume({ session: "ses_resume" })
  assert.match(resumed, /ses_write/)
  const after = await readFile(await h.located("sessions/ses_write.md"), "utf8")
  assert.match(after, /Spec: .*sessions\/ses_write\/spec\.md/)
})

test("a spec with no seam in Testing decisions still blocks the second task", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.briefEnsure({ title: "No seam", session: "ses_seam" })
  await h.open({ title: "First", task: "seam-one", session: "ses_seam", ...OPEN })
  await assert.rejects(
    () => h.specWrite({ ...SPEC, seams: undefined, session: "ses_seam" }),
    /at least one seam/,
  )
  const path = await h.located("sessions/ses_seam.spec.md")
  await writeFile(path, "# Spec\n\n## Testing decisions\nNo seam here.\n")
  await assert.rejects(
    () => h.open({ title: "Second", task: "seam-two", session: "ses_seam", ...OPEN }),
    /no seam in Testing decisions/,
  )
})

test("spec_write refuses an ungrilled brief only when features.grill is also on", async () => {
  const plain = await fullHost({ features: { spec: true } })
  await plain.briefEnsure({ title: "Grill off", session: "ses_plain" })
  const wrote = await plain.specWrite({ ...SPEC, session: "ses_plain" })
  assert.match(wrote, /Wrote spec/)

  const both = await fullHost({ features: { spec: true, grill: true } })
  await both.briefEnsure({ title: "Grill on", session: "ses_both" })
  await assert.rejects(
    () => both.specWrite({ ...SPEC, session: "ses_both" }),
    /not grilled\. Call brief_grill/,
  )
  await both.briefGrill({ session: "ses_both", status: "skipped", reason: "single known fix" })
  const after = await both.specWrite({ ...SPEC, session: "ses_both" })
  assert.match(after, /Wrote spec/)
})

test("legacy task_open with no session stays open when features.spec is on", async () => {
  const h = await fullHost({ features: { spec: true } })
  const out = await h.open({ title: "Legacy spec", task: "legacy-spec", ...OPEN })
  assert.match(out, /Opened legacy-spec/)
})

test("spec_write does not shell out", async () => {
  const source = await readFile(new URL("../src/tools/spec.ts", import.meta.url), "utf8")
  assert.doesNotMatch(source, /child_process|execFile|spawn\(/)
})
