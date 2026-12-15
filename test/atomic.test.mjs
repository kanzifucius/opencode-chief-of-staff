import assert from "node:assert/strict"
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { writeAtomic } from "../src/store/atomic.ts"

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "chief-atomic-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, "record.md")
  await writeFile(file, "old")
  return { dir, file }
}

test("interrupted staging leaves the previous record intact and removes the sibling", async t => {
  const { dir, file } = await fixture(t)
  async function* interrupted() {
    yield "partial"
    assert.equal((await readdir(dir)).length, 2)
    throw new Error("interrupted")
  }
  await assert.rejects(writeAtomic(file, interrupted()), /interrupted/)
  assert.equal(await readFile(file, "utf8"), "old")
  assert.deepEqual(await readdir(dir), ["record.md"])
})

test("failed rename cleans up staging", async t => {
  const { dir, file } = await fixture(t)
  await rm(file)
  await mkdir(file)
  await assert.rejects(writeAtomic(file, "new"))
  assert.ok((await stat(file)).isDirectory())
  assert.deepEqual(await readdir(dir), ["record.md"])
})

test("concurrent readers see complete versions and replacement preserves permissions", async t => {
  const { dir, file } = await fixture(t)
  await chmod(file, 0o620)
  async function* staged() {
    yield "first"
    await Promise.all(Array.from({ length: 8 }, async () => {
      assert.equal(await readFile(file, "utf8"), "old")
    }))
    yield "second"
  }
  await writeAtomic(file, staged())
  assert.equal(await readFile(file, "utf8"), "firstsecond")
  assert.equal((await stat(file)).mode & 0o777, 0o620)
  assert.deepEqual(await readdir(dir), ["record.md"])
})

test("a stale file lock is reclaimed", async t => {
  const { utimes } = await import("node:fs/promises")
  const { withFileLock } = await import("../src/store/atomic.ts")
  const { dir } = await fixture(t)
  const lock = join(dir, "x.lock")
  await mkdir(lock)
  const old = new Date(Date.now() - 10 * 60 * 1000)
  await utimes(lock, old, old)
  assert.equal(await withFileLock(lock, "test", async () => "ok"), "ok")
})

test("a stale db lock is reclaimed", async t => {
  const { openChiefDb, withDbLock } = await import("../src/store/db.ts")
  const { dir } = await fixture(t)
  const db = openChiefDb(join(dir, "chief.sqlite"))
  db.prepare("INSERT INTO locks (name, since) VALUES (?, ?)").run("n", new Date(Date.now() - 10 * 60 * 1000).toISOString())
  assert.equal(await withDbLock(db, "n", "test", async () => "ok"), "ok")
})
