import Database from 'better-sqlite3-multiple-ciphers';
import { statSync } from 'node:fs';
import { MIGRATIONS, type Migration } from './migrations';
import { isPlain } from './files';

export type Db = Database.Database;

/** 256-bit key as 64 lowercase hex chars; only this shape ever reaches a PRAGMA string. */
export const DB_KEY = /^[0-9a-f]{64}$/;
const checkKey = (key: string) => {
  if (!DB_KEY.test(key)) throw new Error('invalid database key');
};

/**
 * Opens (or creates) an encrypted database (SQLite3 Multiple Ciphers, ChaCha20-Poly1305) with the
 * pragmas every connection needs. A wrong key or a damaged file throws here, not on first use.
 */
export function openDb(file: string, key: string, options: { readOnly?: boolean } = {}): Db {
  checkKey(key);
  const readOnly = options.readOnly ?? false;
  const db = new Database(file, { readonly: readOnly, fileMustExist: readOnly });
  try {
    db.pragma(`hexkey = '${key}'`);
    db.prepare('SELECT count(*) FROM sqlite_master').get(); // fails now if the key is wrong
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    if (!readOnly) {
      db.pragma('journal_mode = WAL');
      // FULL: a committed transaction survives a power cut too, not just a killed process.
      db.pragma('synchronous = FULL');
    }
  } catch (error) {
    db.close(); // a damaged file must not stay locked, or it cannot be moved aside on Windows
    throw error;
  }
  return db;
}

/**
 * Encrypts a plain database in place (rekey runs as one SQLite transaction, so a crash leaves it
 * plain and whole). Rekey does not work in WAL mode, so the WAL is folded back in first.
 * Returns true when the file was plain.
 */
export function encryptIfPlain(file: string, key: string): boolean {
  checkKey(key);
  // A hardlinked file is shared with something outside our folder: never rewrite it in place.
  if (!isPlain(file) || statSync(file).nlink > 1) return false;
  const db = new Database(file, { fileMustExist: true });
  try {
    db.pragma('journal_mode = DELETE');
    db.pragma(`hexrekey = '${key}'`);
  } finally {
    db.close();
  }
  return true;
}

/** Runs `fn` inside one write transaction; rolls back if it throws. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function schemaVersion(db: Db): number {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!table) return 0;
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as {
    v: number | null;
  };
  return row.v ?? 0;
}

export const latestVersion = (migrations: readonly Migration[] = MIGRATIONS) =>
  migrations.at(-1)?.version ?? 0;

/** Migrations newer than the database, in order. Throws if the database comes from a newer app. */
export function pendingMigrations(
  db: Db,
  migrations: readonly Migration[] = MIGRATIONS,
): Migration[] {
  const current = schemaVersion(db);
  if (current > latestVersion(migrations)) throw new Error('database is newer than this app');
  return migrations.filter((m) => m.version > current);
}

/** Applies pending migrations, each in its own transaction (forward-only). Returns how many ran. */
export function migrate(db: Db, migrations: readonly Migration[] = MIGRATIONS): number {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT',
  );
  const pending = pendingMigrations(db, migrations);
  for (const m of pending) {
    transaction(db, () => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        Date.now(),
      );
    });
  }
  return pending.length;
}

/** True when SQLite finds no corruption in the file. */
export function isIntact(db: Db): boolean {
  const rows = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
  return rows.length === 1 && rows[0]?.integrity_check === 'ok';
}
