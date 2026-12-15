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

test("withLock times out when the same name is held", async () => {
  const home = await tempHome()
  try {
    const store = openStore(home, ".chief")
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
