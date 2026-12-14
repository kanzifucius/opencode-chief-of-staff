// Optional ## Phases parsing and the implement gate when more than one item is open.
import assert from "node:assert/strict"
import { test } from "node:test"
import { openPhases, phaseRefIn, phasesOf, resolvePhase } from "../src/policy/phases.ts"
import { fullHost } from "./harness.mjs"

const known = { cause_known: true, design_choice: false }

const multi = `# T-1
Goal: ship the change
Scope: the wiki page only
Done when: npm test

## Phases
- [ ] Wire schema
- [ ] Add API
- [x] Notes already taken
`

test("phasesOf reads open and done items under ## Phases", () => {
  const phases = phasesOf(multi)
  assert.deepEqual(
    phases?.map((phase) => ({ index: phase.index, name: phase.name, open: phase.open })),
    [
      { index: 1, name: "Wire schema", open: true },
      { index: 2, name: "Add API", open: true },
      { index: 3, name: "Notes already taken", open: false },
    ],
  )
  assert.equal(openPhases(phases).length, 2)
  assert.equal(phasesOf("# T-1\nDone when: npm test\n"), undefined)
  assert.equal(phasesOf("# T-1\n## Other\n- [ ] x\n"), undefined)
})

test("phaseRefIn and resolvePhase accept an index or a name", () => {
  const phases = phasesOf(multi)
  assert.equal(phaseRefIn("[impl/low] T-1 phase 2 more", phases), "2")
  assert.equal(resolvePhase(phases, "2")?.name, "Add API")
  assert.equal(phaseRefIn('[impl/low] T-1 phase "Wire schema"', phases), "Wire schema")
  assert.equal(phaseRefIn("[impl/low] T-1 phase Wire schema next", phases), "Wire schema")
  assert.equal(resolvePhase(phases, "wire")?.name, "Wire schema")
  assert.equal(phaseRefIn("[impl/low] T-1 x", phases), undefined)
})

test("a brief with several open phases requires a named phase on implement", async () => {
  const h = await fullHost()
  await h.size({ task: "T-1", paths: [h.note] })
  await h.rate({ task: "T-1", files: [h.note], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1", multi)
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 x"),
    /has 2 open phases.*phase 1.*Wire schema/,
  )
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 phase 9"),
    /No phase matching "9"/,
  )
  await assert.rejects(
    h.delegate("worker", "[impl/low] T-1 phase 3"),
    /Phase 3 \(Notes already taken\) is already done/,
  )
  const sent = await h.delegate("worker", "[impl/low] T-1 phase 1")
  assert.match(sent.prompt, /Phase: 1\. Wire schema\. Do only this phase in this session/)
  assert.match(await h.taskFile("T-1"), /^phase: 1\. Wire schema$/m)
  const byName = await h.delegate("worker", "[impl/low] T-1 phase Add API")
  assert.match(byName.prompt, /Phase: 2\. Add API/)
  assert.match(await h.taskFile("T-1"), /^phase: 2\. Add API$/m)
})

test("briefs without ## Phases, or with at most one open phase, stay bare-implement", async () => {
  const h = await fullHost()
  await h.size({ task: "T-1", paths: [h.note] })
  await h.rate({ task: "T-1", files: [h.note], ...known })
  await h.stakes({ task: "T-1", stakes: "high" })
  await h.brief("T-1")
  const plain = await h.delegate("worker", "[impl/low] T-1 x")
  assert.doesNotMatch(plain.prompt, /Phase:/)
  assert.doesNotMatch(await h.taskFile("T-1"), /^phase:/m)

  await h.brief(
    "T-1",
    `# T-1\nGoal: x\nScope: x\nDone when: npm test\n\n## Phases\n- [x] Done\n- [ ] Only one left\n`,
  )
  const one = await h.delegate("worker", "[impl/low] T-1 x")
  assert.doesNotMatch(one.prompt, /Phase:/)

  await h.brief(
    "T-1",
    `# T-1\nGoal: x\nScope: x\nDone when: npm test\n\n## Phases\n1. First slice\n2. Second slice\n`,
  )
  await assert.rejects(h.delegate("worker", "[impl/low] T-1 x"), /has 2 open phases/)
  const numbered = await h.delegate("worker", "[impl/low] T-1 phase 2")
  assert.match(numbered.prompt, /Phase: 2\. Second slice/)
})
