import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations';

export type Db = DatabaseSync;

/** Opens (or creates) the database with the pragmas every connection needs. */
export function openDb(file: string, options: { readOnly?: boolean } = {}): Db {
  const db = new DatabaseSync(file, {
    readOnly: options.readOnly ?? false,
    enableForeignKeyConstraints: true,
  });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    if (!options.readOnly) {
      db.exec('PRAGMA journal_mode = WAL');
      // FULL: a committed transaction survives a power cut too, not just a killed process.
      db.exec('PRAGMA synchronous = FULL');
    }
  } catch (error) {
    db.close(); // a damaged file must not stay locked, or it cannot be moved aside on Windows
    throw error;
  }
  return db;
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
