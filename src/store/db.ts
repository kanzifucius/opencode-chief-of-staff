import { DatabaseSync } from "node:sqlite";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Machine JSON kinds that live in chief.sqlite. Markdown briefs, tasks, and reports stay on disk. */
export const SQLITE_KINDS = [
  "events",
  "runs",
  "run-sessions",
  "closures",
  "history",
  "profiles",
] as const;

export type SqliteKind = (typeof SQLITE_KINDS)[number];

export const SCHEMA_VERSION = "1";

export type ChiefDb = DatabaseSync;

export function isSqliteKind(kind: string): kind is SqliteKind {
  return (SQLITE_KINDS as readonly string[]).includes(kind);
}

export function openChiefDb(dbPath: string): ChiefDb {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 3000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE TABLE IF NOT EXISTS locks (
      name TEXT PRIMARY KEY NOT NULL,
      since TEXT NOT NULL
    );
  `);
  const version = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get("schema_version") as { value: string } | undefined;
  if (!version) {
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(
      "schema_version",
      SCHEMA_VERSION,
    );
  } else if (version.value !== SCHEMA_VERSION) {
    throw new Error(
      `chief.sqlite schema_version ${version.value} is not supported (expected ${SCHEMA_VERSION}).`,
    );
  }
  return db;
}

export function dbLoad<T>(
  db: ChiefDb,
  kind: string,
  id: string,
): T | undefined {
  const row = db
    .prepare("SELECT payload FROM records WHERE kind = ? AND id = ?")
    .get(kind, id) as { payload: string } | undefined;
  if (!row) return undefined;
  try {
    return JSON.parse(row.payload) as T;
  } catch (error) {
    throw new Error(
      `chief.sqlite ${kind}/${id} holds unreadable JSON: ${(error as Error).message}`,
    );
  }
}

export function dbAll<T>(db: ChiefDb, kind: string): T[] {
  return dbEntries<T>(db, kind).map((row) => row.value);
}

export function dbEntries<T>(
  db: ChiefDb,
  kind: string,
): { id: string; value: T }[] {
  const rows = db
    .prepare("SELECT id, payload FROM records WHERE kind = ? ORDER BY id")
    .all(kind) as {
    id: string;
    payload: string;
  }[];
  // A corrupt row is skipped so one bad record does not hide the rest.
  const found: { id: string; value: T }[] = [];
  for (const row of rows) {
    try {
      found.push({ id: row.id, value: JSON.parse(row.payload) as T });
    } catch {
      continue;
    }
  }
  return found;
}

export function dbSave(db: ChiefDb, kind: string, id: string, value: unknown) {
  db.prepare(
    `INSERT INTO records (kind, id, payload) VALUES (?, ?, ?)
     ON CONFLICT(kind, id) DO UPDATE SET payload = excluded.payload`,
  ).run(kind, id, JSON.stringify(value));
}

/** Publish a record only when the id is new. Used for immutable events. Returns true when a row already existed. */
export function dbInsertIgnore(
  db: ChiefDb,
  kind: string,
  id: string,
  value: unknown,
): boolean {
  const result = db
    .prepare(
      "INSERT OR IGNORE INTO records (kind, id, payload) VALUES (?, ?, ?)",
    )
    .run(kind, id, JSON.stringify(value));
  return result.changes === 0;
}

export function dbRemove(db: ChiefDb, kind: string, id: string) {
  db.prepare("DELETE FROM records WHERE kind = ? AND id = ?").run(kind, id);
}

export function dbListLocks(db: ChiefDb): string[] {
  return (
    db.prepare("SELECT name FROM locks ORDER BY name").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

export function dbHasLock(db: ChiefDb, name: string): boolean {
  return Boolean(
    db.prepare("SELECT 1 AS ok FROM locks WHERE name = ?").get(name),
  );
}

// A lock older than this belongs to a crashed process; the next caller reclaims it.
export const LOCK_STALE_MS = 5 * 60 * 1000;

/**
 * Hold a named lock across an async critical section without wrapping the whole
 * section in one SQLite write transaction (closes may call git for a long time).
 */
export async function withDbLock<T>(
  db: ChiefDb,
  name: string,
  kind: string,
  write: () => Promise<T>,
): Promise<T> {
  const deadline = performance.now() + 3000;
  for (;;) {
    try {
      db.prepare("INSERT INTO locks (name, since) VALUES (?, ?)").run(
        name,
        new Date().toISOString(),
      );
      break;
    } catch (error) {
      const code = (error as { code?: string }).code;
      const msg = String((error as Error).message ?? error);
      if (
        code !== "SQLITE_CONSTRAINT_PRIMARYKEY" &&
        !msg.includes("UNIQUE constraint failed")
      ) {
        throw error;
      }
      const held = db
        .prepare("SELECT since FROM locks WHERE name = ?")
        .get(name) as { since?: string } | undefined;
      const since = held?.since ? Date.parse(held.since) : Number.NaN;
      if (Number.isFinite(since) && Date.now() - since > LOCK_STALE_MS) {
        db.prepare("DELETE FROM locks WHERE name = ? AND since = ?").run(
          name,
          held?.since ?? "",
        );
        continue;
      }
      if (performance.now() >= deadline) {
        throw new Error(`Timed out waiting for ${kind} lock: ${name}`);
      }
      await delay(10);
    }
  }
  try {
    return await write();
  } finally {
    db.prepare("DELETE FROM locks WHERE name = ?").run(name);
  }
}

/**
 * Import loose JSON files for machine kinds into the database.
 * Unreadable files are left in place for reconcile. Successfully imported files are removed.
 */
export async function migrateJsonKinds(
  db: ChiefDb,
  file: (...parts: string[]) => string,
) {
  for (const kind of SQLITE_KINDS) {
    const folder = file(kind);
    if (!(await exists(folder))) continue;
    const names = await readdir(folder).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const id = name.slice(0, -5);
      const target = path.join(folder, name);
      let text: string;
      try {
        text = await readFile(target, "utf8");
      } catch {
        continue;
      }
      try {
        JSON.parse(text);
      } catch {
        continue;
      }
      const existing = db
        .prepare("SELECT 1 AS ok FROM records WHERE kind = ? AND id = ?")
        .get(kind, id);
      if (!existing) {
        db.prepare(
          "INSERT OR IGNORE INTO records (kind, id, payload) VALUES (?, ?, ?)",
        ).run(kind, id, text);
      }
      await rm(target, { force: true });
    }
  }
}
