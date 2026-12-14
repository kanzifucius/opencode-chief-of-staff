// brief_migrate: absorb legacy briefs/<id>.md into the session brief.
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { openStore } from "../src/store/paths.ts"
import { loadSessionBrief } from "../src/store/sessions.ts"
import { loadTask as loadTaskFile } from "../src/store/tasks.ts"
import { fullHost } from "./harness.mjs"

test("brief_migrate links open legacy briefs and leaves files unless cleanup", async () => {
  const h = await fullHost()
  await h.open({ title: "Legacy A", task: "leg-a", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  await h.open({ title: "Legacy B", task: "leg-b", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  await h.brief("leg-a", "# leg-a\nGoal: g1\nScope: s1\nDone when: `npm test`\n")
  await h.brief("leg-b", "# leg-b\nGoal: g2\nScope: s2\nDone when: `npm run lint`\n")

  const out = await h.briefMigrate({ session: "ses_mig", title: "Migrated sprint" })
  assert.match(out, /Migrated legacy briefs onto session brief ses_mig|Created session brief ses_mig/)
  assert.match(out, /Linked: leg-a, leg-b|Linked: leg-b, leg-a/)
  assert.match(out, /Legacy brief files left on disk/)

  const store = openStore(h.home, h.stateDir)
  const brief = await loadSessionBrief(store, "ses_mig")
  assert.ok(brief)
  assert.equal(brief.tasks.length, 2)
  assert.ok(brief.tasks.some((entry) => entry.id === "leg-a" && entry.doneWhen?.includes("npm test")))
  assert.match(await h.taskFile("leg-a"), /^brief_session: ses_mig$/m)
  assert.equal(await readFile(await h.located("briefs/leg-a.md"), "utf8").then(() => true, () => false), true)

  const cleaned = await h.briefMigrate({ session: "ses_mig", cleanup: true })
  assert.match(cleaned, /Linked: \(none\)/)
  // Already bound — cleanup on a second pass does not re-remove unless we migrate fresh.
  assert.equal(await readFile(await h.located("briefs/leg-a.md"), "utf8").then(() => true, () => false), true)
})

test("brief_migrate cleanup removes legacy files when linking", async () => {
  const h = await fullHost()
  await h.open({ title: "Clean me", task: "leg-clean", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  await h.brief("leg-clean", "# leg-clean\nGoal: g\nScope: s\nDone when: `npm test`\n")
  const out = await h.briefMigrate({ session: "ses_clean", cleanup: true })
  assert.match(out, /Linked: leg-clean/)
  assert.match(out, /Removed legacy files: .*briefs\/leg-clean\.md/)
  assert.equal(await readFile(await h.located("briefs/leg-clean.md"), "utf8").then(() => true, () => false), false)
  const store = openStore(h.home, h.stateDir)
  assert.equal((await loadTaskFile(store, "leg-clean"))?.briefSession, "ses_clean")
})

test("brief_migrate binds brief_session to the slug file key, not the OpenCode session id", async () => {
  const h = await fullHost()
  await h.briefEnsure({ title: "Slug sprint", slug: "mig-sprint", session: "ses_slug_mig" })
  await h.open({ title: "Legacy slug", task: "leg-slug", doneWhen: "`npm test`", ac: "WHEN the task is done, the system SHALL pass its checks."})
  await h.brief("leg-slug", "# leg-slug\nGoal: g\nScope: s\nDone when: `npm test`\n")

  const out = await h.briefMigrate({ session: "ses_slug_mig" })
  assert.match(out, /Migrated legacy briefs onto session brief mig-sprint/)
  assert.match(out, /\.chief\/sessions\/mig-sprint\/brief\.md/)
  assert.doesNotMatch(out, /sessions\/ses_slug_mig/)
  assert.match(out, /Linked: leg-slug/)

  assert.match(await h.taskFile("leg-slug"), /^brief_session: mig-sprint$/m)
  const store = openStore(h.home, h.stateDir)
  assert.equal((await loadTaskFile(store, "leg-slug"))?.briefSession, "mig-sprint")
  const brief = await loadSessionBrief(store, "mig-sprint")
  assert.ok(brief?.tasks.some((entry) => entry.id === "leg-slug"))

  // A second pass must treat the slug binding as already bound to this brief.
  const again = await h.briefMigrate({ session: "ses_slug_mig" })
  assert.match(again, /Linked: \(none\)/)
  assert.match(again, /already bound/)
})
