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

test("the spec gate follows features.workflow and a flat spec key is ignored", () => {
  assert.equal(resolveConfig({}).spec, true)
  assert.equal(resolveConfig({ features: { workflow: "light" } }).spec, false)
  assert.equal(resolveConfig({ spec: false }).spec, true)
})

test("spec_write is registered only when features.spec is on", async () => {
  const off = await fullHost({ features: { spec: false } })
  assert.equal(off.tools.spec_write, undefined)
  const on = await fullHost({ features: { spec: true } })
  assert.equal(typeof on.tools.spec_write.execute, "function")
  assert.doesNotMatch(on.tools.spec_write.description, /git /)
})

test("with the flag off, a second task opens without a spec", async () => {
  const h = await fullHost({ features: { spec: false } })
  await h.sessionStart({ title: "Flag off", session: "ses_spec_off" })
  const first = await h.open({ title: "First", task: "spec-off-one", session: "ses_spec_off", ...OPEN })
  const second = await h.open({ title: "Second", task: "spec-off-two", session: "ses_spec_off", ...OPEN })
  assert.match(first, /Opened spec-off-one/)
  assert.match(second, /Opened spec-off-two/)
})

test("with the flag on, the first task opens and the second refuses without a spec", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Needs spec", session: "ses_spec" })
  const first = await h.open({ title: "First", task: "spec-one", session: "ses_spec", ...OPEN })
  assert.match(first, /Opened spec-one/)
  await assert.rejects(
    () => h.open({ title: "Second", task: "spec-two", session: "ses_spec", ...OPEN }),
    /sessions\/ses_spec\/spec\.md has no spec yet/,
  )
})

test("spec_write keeps decisions and writes task seams into the session spec, then the second task opens", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "Write spec", session: "ses_write" })
  await h.sessionDecide({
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
  assert.match(spec, /^status: open$/m)
  assert.match(spec, /^## Tasks$/m)
  assert.match(spec, /`spec-write-one`/)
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
  const resumed = await h.docResume({ session: "ses_resume" })
  assert.match(resumed, /ses_write/)
  const after = await readFile(await h.located("sessions/ses_write.md"), "utf8")
  assert.match(after, /^## Testing decisions$/m)
  assert.match(after, /`spec-write-two`/)
})

test("a spec with no seam in Testing decisions still blocks the second task", async () => {
  const h = await fullHost({ features: { spec: true } })
  await h.sessionStart({ title: "No seam", session: "ses_seam" })
  await h.open({ title: "First", task: "seam-one", session: "ses_seam", ...OPEN })
  await assert.rejects(
    () => h.specWrite({ ...SPEC, seams: undefined, session: "ses_seam" }),
    /at least one seam/,
  )
  const path = await h.located("sessions/ses_seam.spec.md")
  const text = await readFile(path, "utf8")
  await writeFile(path, text.replace(/^## Tasks$/m, "## Testing decisions\nNo seam here.\n\n## Tasks"))
  await assert.rejects(
    () => h.open({ title: "Second", task: "seam-two", session: "ses_seam", ...OPEN }),
    /no seam in Testing decisions/,
  )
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
