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

export async function withFileLock<T>(lock: string, kind: string, write: () => Promise<T>) {
  const deadline = performance.now() + 3000
  for (;;) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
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
