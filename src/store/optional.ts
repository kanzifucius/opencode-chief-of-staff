import { readdir, readFile } from "node:fs/promises"

function missing(path: string, error: NodeJS.ErrnoException) {
  if (error.code === "ENOENT") return undefined
  // Some errors (notably EISDIR on read) omit the filename.
  if (error.path === path) throw error
  throw Object.assign(new Error(`${path}: ${error.message}`, { cause: error }), { path, code: error.code })
}

export function readOptional(path: string) {
  return readFile(path, "utf8").catch(error => missing(path, error))
}

export function listOptional(path: string) {
  return readdir(path).catch(error => missing(path, error) ?? [])
}
