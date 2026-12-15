import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { appendEvent, workflowEvents } from "../src/store/events.ts"
import { openStore } from "../src/store/paths.ts"

async function tempHome() {
  const home = await mkdtemp(path.join(tmpdir(), "chief-sqlite-store-"))
  return home
}

test("machine kinds write to chief.sqlite, not loose JSON files", async () => {
  const home = await tempHome()
  try {
    const store = openStore(home, ".chief")
    await store.ready
    await store.save("profiles", "chief", { profile: "balanced" })
    await appendEvent(store, {
      kind: "lifecycle",
      action: "created",
      actor: "chief",
      task: "demo",
      reasons: ["status set"],
    }, "sqlite-test-event")
    const again = await appendEvent(store, {
      kind: "lifecycle",
      action: "created",
      actor: "chief",
      task: "demo",
      reasons: ["status set"],
    }, "sqlite-test-event")
    assert.equal(again.duplicate, true)
    assert.deepEqual(await store.load("profiles", "chief"), { profile: "balanced" })
    assert.equal((await workflowEvents(store, "demo")).length, 1)
    await assert.rejects(() => readFile(path.join(home, ".chief", "profiles", "chief.json")))
    await assert.rejects(() => readFile(path.join(home, ".chief", "events", `${again.eventId}.json`)))
    await readFile(path.join(home, ".chief", "chief.sqlite"))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("readable legacy JSON is imported into chief.sqlite and removed", async () => {
  const home = await tempHome()
  try {
    const events = path.join(home, ".chief", "events")
    await mkdir(events, { recursive: true })
    const eventId = "a".repeat(64)
    const payload = {
      eventId,
      kind: "routing",
      action: "routed",
      actor: "chief",
      task: "T-1",
      reasons: ["imported"],
      timestamp: "2026-01-01T00:00:00.000Z",
    }
    await writeFile(path.join(events, `${eventId}.json`), `${JSON.stringify(payload)}\n`)
    await writeFile(path.join(events, "broken.json"), "{")
    const store = openStore(home, ".chief")
    await store.ready
    assert.deepEqual(await store.load("events", eventId), payload)
    await assert.rejects(() => readFile(path.join(events, `${eventId}.json`)))
    assert.equal(await readFile(path.join(events, "broken.json"), "utf8"), "{")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("withLock times out when the same name is held", async () => {
  const home = await tempHome()
  try {
    const store = openStore(home, ".chief")
    await store.ready
    let release
    const held = new Promise((resolve) => {
      release = resolve
    })
    let markHeld
    const locked = new Promise((resolve) => {
      markHeld = resolve
    })
    const first = store.withLock("task:demo", "task", async () => {
      markHeld()
      await held
      return "done"
    })
    await locked
    await assert.rejects(
      () => store.withLock("task:demo", "task", async () => "nope"),
      /Timed out waiting for task lock/,
    )
    release()
    assert.equal(await first, "done")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
