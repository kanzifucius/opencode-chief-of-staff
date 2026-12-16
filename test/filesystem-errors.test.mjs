import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { test } from "node:test"
import { independentStores } from "./harness.mjs"
import { listSessionDocs, loadSessionDoc } from "../src/store/session-codec.ts"
import { dbSaveSession } from "../src/store/session-db.ts"

test("sessions: only a missing row uses the fallback; an unreadable view is an error", async () => {
  const { left } = await independentStores()
  assert.equal(await loadSessionDoc(left, "ses_a"), undefined)
  assert.deepEqual(await listSessionDocs(left), [])
  dbSaveSession(left.openDb(), { session: "ses_a", chats: ["ses_a"], title: "A", status: "open", decisions: [],
    checklist: [], specSeam: false, updated: "2026-01-01T00:00:00.000Z" })
  // A row with no view yet reads as an empty document.
  assert.equal((await loadSessionDoc(left, "ses_a")).title, "A")
  const path = left.file("sessions", "ses_a", "spec.md")
  await mkdir(path, { recursive: true })
  await assert.rejects(loadSessionDoc(left, "ses_a"), { code: "EISDIR", path })
})

test("a store from before the sessions table opens and gains it without a version change", async () => {
  const { mkdtemp } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const path = await import("node:path")
  const { openChiefDb, SCHEMA_VERSION } = await import("../src/store/db.ts")
  const file = path.join(await mkdtemp(path.join(tmpdir(), "old-store-")), "chief.sqlite")
  openChiefDb(file).exec("DROP TABLE sessions")
  const db = openChiefDb(file)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 0)
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, SCHEMA_VERSION)
})
