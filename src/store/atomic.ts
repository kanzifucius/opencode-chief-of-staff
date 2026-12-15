import { setTimeout as delay } from "node:timers/promises"
import { randomUUID } from "node:crypto"
import { mkdir, open, rename, rm, rmdir, stat } from "node:fs/promises"
import { dirname, join } from "node:path"

export async function writeAtomic(file: string, contents: string | AsyncIterable<string>) {
  const mode = await stat(file).then(info => info.mode & 0o777, error => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
  const temporary = join(dirname(file), `.chief-${randomUUID()}.tmp`)
  const handle = await open(temporary, "wx", mode)
  try {
    try {
      await handle.writeFile(contents)
      // Creation applies the umask even when replacing an existing record.
      if (mode !== undefined) await handle.chmod(mode)
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

// A lock directory older than this belongs to a crashed process; the next caller reclaims it.
export const LOCK_STALE_MS = 5 * 60 * 1000

export async function withFileLock<T>(lock: string, kind: string, write: () => Promise<T>) {
  const deadline = performance.now() + 3000
  for (;;) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const info = await stat(lock).catch(() => undefined)
      if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        await rmdir(lock).catch(() => undefined)
        continue
      }
      if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${kind} lock: ${lock}`)
      await delay(10)
    }
  }
  try {
    return await write()
  } finally {
    await rmdir(lock)
  }
}
