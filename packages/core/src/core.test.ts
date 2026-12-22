import Database from 'better-sqlite3-multiple-ciphers';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { cpSync, linkSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Core, CoreError, MANUAL_BACKUP_INTERVAL_MS } from './core';
import { logActivity, pruneActivity } from './log/activity';
import { listBackups, setAsideDamaged } from './storage/backup';
import { hasEncryptedData } from './storage/files';
import { isIntact, migrate, openDb, schemaVersion } from './storage/db';
import { MIGRATIONS, type Migration } from './storage/migrations';

const LATEST = MIGRATIONS.at(-1)?.version ?? 0;
import { searchMessages, toFtsQuery } from './storage/search';

const tmp = () => mkdtempSync(join(tmpdir(), 'orquel-core-'));
const KEY = 'a1'.repeat(32);
const dbOf = (dir: string) => openDb(join(dir, 'orquel.db'), KEY);

function addMessage(dir: string, content: string, id: string = crypto.randomUUID()) {
  const db = dbOf(dir);
  db.prepare(
    "INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 't', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, 'c1', 'user', ?, 0)",
  ).run(id, content);
  db.close();
}
const count = (dir: string, table: string) => {
  const db = dbOf(dir);
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  db.close();
  return n;
};

describe('migrations', () => {
  it('creates the schema once and is idempotent', () => {
    const db = dbOf(tmp());
    expect(migrate(db)).toBe(MIGRATIONS.length);
    expect(migrate(db)).toBe(0);
    expect(schemaVersion(db)).toBe(MIGRATIONS.at(-1)?.version);
  });

  it('upgrades a database from the previous version, keeps its data and backs it up first', () => {
    const dir = tmp();
    const old = new Core(dir, KEY); // today's schema = the "previous version" fixture
    old.start();
    addMessage(dir, 'kept across upgrades');
    old.close();
    const next: Migration[] = [
      ...MIGRATIONS,
      { version: 99, name: 'add_tag', sql: 'ALTER TABLE messages ADD COLUMN tag TEXT' },
    ];
    const core = new Core(dir, KEY, next);
    expect(core.start()).toEqual({ state: 'ok' });
    core.close();
    expect(count(dir, 'messages')).toBe(1);
    expect(
      listBackups(dir).some((b) => b.reason === 'migration' && b.schemaVersion === LATEST),
    ).toBe(true);
    const db = dbOf(dir);
    expect(schemaVersion(db)).toBe(99);
    db.close();
  });

  it('turns conversations saved before branches into one straight line', () => {
    const dir = tmp();
    const before = new Core(dir, KEY, MIGRATIONS.slice(0, 5));
    before.start();
    before.close();
    const db = dbOf(dir);
    db.prepare(
      "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 't', 0, 0)",
    ).run();
    const add = db.prepare(
      "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, 'c1', ?, ?, ?)",
    );
    add.run('m1', 'user', 'a', 1);
    add.run('m2', 'assistant', 'b', 1); // same time: insertion order decides
    add.run('m3', 'user', 'c', 2);
    db.close();
    const core = new Core(dir, KEY);
    core.start();
    core.close();
    const after = dbOf(dir);
    expect(after.prepare('SELECT id, parent_id FROM messages ORDER BY rowid').all()).toEqual([
      { id: 'm1', parent_id: null },
      { id: 'm2', parent_id: 'm1' },
      { id: 'm3', parent_id: 'm2' },
    ]);
    expect(after.prepare("SELECT head_id FROM conversations WHERE id = 'c1'").get()).toEqual({
      head_id: 'm3',
    });
    after.close();
  });

  it('rolls back a failing migration and refuses databases from a newer app', () => {
    const dir = tmp();
    new Core(dir, KEY).start();
    const broken = [
      ...MIGRATIONS,
      { version: LATEST + 1, name: 'bad', sql: 'CREATE TABLE t(x); SELECT nope FROM missing;' },
    ];
    expect(() => migrate(dbOf(dir), broken)).toThrow();
    const db = dbOf(dir);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 't'").get()).toBeUndefined();
    expect(schemaVersion(db)).toBe(LATEST);
    db.close();
    expect(() => new Core(dir, KEY, []).start()).toThrow(CoreError);
  });
});

describe('search', () => {
  it('finds words regardless of accents and keeps the index in step', () => {
    const dir = tmp();
    new Core(dir, KEY).start();
    addMessage(dir, 'La acción terminó bien', 'm1');
    addMessage(dir, 'otra cosa', 'm2');
    let db = dbOf(dir);
    expect(searchMessages(db, 'accion').map((h) => h.id)).toEqual(['m1']);
    expect(searchMessages(db, 'termi')[0]?.snippet).toContain('[terminó]');
    db.prepare("UPDATE messages SET content = 'cambiado' WHERE id = 'm1'").run();
    expect(searchMessages(db, 'accion')).toEqual([]);
    db.prepare("DELETE FROM messages WHERE id = 'm2'").run();
    expect(searchMessages(db, 'otra')).toEqual([]);
    db.close();
    db = dbOf(dir);
    expect(isIntact(db)).toBe(true);
    db.close();
  });

  it('treats query syntax typed by the user as plain words', () => {
    expect(toFtsQuery('a" OR NEAR(b) *')).toBe('"a"* "OR"* "NEAR"* "b"*');
    expect(toFtsQuery('  "*" ')).toBeUndefined();
    const db = dbOf(tmp());
    migrate(db);
    expect(() => searchMessages(db, 'x") OR content:*')).not.toThrow();
  });
});

describe('backups', () => {
  it('restores data and settings, never copies secrets, and keeps an undo point', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'settings.json'), '{"theme":"night"}');
    writeFileSync(join(dir, 'secrets.json'), '{"entries":{"k":"cipher"}}');
    const core = new Core(dir, KEY);
    core.start();
    addMessage(dir, 'before');
    core.handle({ cmd: 'backup.beforeUpdate' });
    expect(core.handle({ cmd: 'backup.list' }).map((b) => b.reason)).toContain('migration');
    const backup = core.handle({ cmd: 'backup.create' });
    expect(readdirSync(join(dir, 'backups', backup.id)).sort()).toEqual([
      'manifest.json',
      'orquel.db',
      'settings.json',
    ]);

    addMessage(dir, 'after');
    writeFileSync(join(dir, 'settings.json'), '{"theme":"day"}');
    core.handle({ cmd: 'backup.restore', id: backup.id });
    expect(count(dir, 'messages')).toBe(1);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{"theme":"night"}');
    expect(listBackups(dir).map((b) => b.reason)).toContain('restore');
    expect(count(dir, 'activity_log')).toBeGreaterThan(0);
    core.close();
  });

  it('refuses unknown or damaged backups and leaves the live data alone', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    addMessage(dir, 'live');
    expect(() => core.handle({ cmd: 'backup.restore', id: '20200101-000000-manual' })).toThrow(
      'not-found',
    );
    const backup = core.handle({ cmd: 'backup.create' });
    writeFileSync(join(dir, 'backups', backup.id, 'orquel.db'), 'not a database');
    expect(() => core.handle({ cmd: 'backup.restore', id: backup.id })).toThrow('damaged');
    expect(count(dir, 'messages')).toBe(1);
    core.close();
  });

  it('ignores backups reached through a junction, so pruning never deletes outside backups/', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    const day = (n: number) => new Date(2026, 11, n, 9);
    core.start(day(1));
    // A real backup copied outside the data folder, plus a file that must survive.
    const outside = join(tmp(), 'elsewhere');
    const first = listBackups(dir)[0];
    if (!first) throw new Error('no backup');
    cpSync(join(dir, 'backups', first.id), outside, { recursive: true });
    writeFileSync(join(outside, 'canary.txt'), 'keep me');
    const oldId = '20250101-090000-daily';
    writeFileSync(
      join(outside, 'manifest.json'),
      JSON.stringify({ format: 1, id: oldId, reason: 'daily', createdAt: 0, schemaVersion: 1 }),
    );
    mkdirSync(join(dir, 'backups'), { recursive: true });
    symlinkSync(outside, join(dir, 'backups', oldId), 'junction');

    expect(listBackups(dir).map((b) => b.id)).not.toContain(oldId);
    for (let n = 2; n <= 10; n++) core.dailyBackup(day(n));
    expect(readFileSync(join(outside, 'canary.txt'), 'utf8')).toBe('keep me');
    expect(() => core.handle({ cmd: 'backup.restore', id: oldId })).toThrow('not-found');
    core.close();
  });

  // File symlinks need Developer Mode or admin on Windows; the test is skipped where they cannot be made.
  const canSymlinkFiles = (() => {
    const d = tmp();
    try {
      writeFileSync(join(d, 't'), 'x');
      symlinkSync(join(d, 't'), join(d, 'l'), 'file');
      return true;
    } catch {
      return false;
    }
  })();

  it.runIf(canSymlinkFiles)('ignores backups whose files are symlinks to elsewhere', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    const elsewhere = tmp();
    writeFileSync(join(elsewhere, 'private.txt'), '{"theme":"day"}');
    const real = listBackups(dir)[0];
    if (!real) throw new Error('no backup');
    cpSync(join(dir, 'backups', real.id, 'orquel.db'), join(elsewhere, 'other.db'));

    // Database file linked out of the backup folder: the backup is not listed or restorable.
    const linkedDb = '20250101-090000-manual';
    mkdirSync(join(dir, 'backups', linkedDb));
    writeFileSync(
      join(dir, 'backups', linkedDb, 'manifest.json'),
      JSON.stringify({ format: 1, id: linkedDb, reason: 'manual', createdAt: 1, schemaVersion: 1 }),
    );
    symlinkSync(join(elsewhere, 'other.db'), join(dir, 'backups', linkedDb, 'orquel.db'), 'file');
    expect(listBackups(dir).map((b) => b.id)).not.toContain(linkedDb);
    expect(() => core.handle({ cmd: 'backup.restore', id: linkedDb })).toThrow('not-found');

    // settings.json linked to another file: restore keeps the database but never copies that file.
    writeFileSync(join(dir, 'settings.json'), '{"theme":"night"}');
    const backup = core.handle({ cmd: 'backup.create' });
    const linked = join(dir, 'backups', backup.id, 'settings.json');
    rmSync(linked);
    symlinkSync(join(elsewhere, 'private.txt'), linked, 'file');
    core.handle({ cmd: 'backup.restore', id: backup.id });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{"theme":"night"}');
    core.close();
  });

  it('caps manual backups to one every few seconds', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    core.handle({ cmd: 'backup.create' });
    expect(() => core.handle({ cmd: 'backup.create' })).toThrow('too-soon');
    expect(MANUAL_BACKUP_INTERVAL_MS).toBeLessThanOrEqual(10_000);
    core.close();
  });

  it('refuses a damaged backup without leaving a safety copy behind', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    const backup = core.handle({ cmd: 'backup.create' });
    writeFileSync(join(dir, 'backups', backup.id, 'orquel.db'), 'not a database');
    const before = listBackups(dir).length;
    expect(() => core.handle({ cmd: 'backup.restore', id: backup.id })).toThrow('damaged');
    expect(listBackups(dir)).toHaveLength(before);
    core.close();
  });

  it('takes one daily backup per day and keeps the newest 7', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    const day = (n: number) => new Date(2026, 11, n, 9);
    core.start(day(1));
    core.dailyBackup(day(1));
    expect(listBackups(dir)).toHaveLength(1);
    for (let n = 2; n <= 10; n++) core.dailyBackup(day(n));
    const daily = listBackups(dir).filter((b) => b.reason === 'daily');
    expect(daily).toHaveLength(7);
    expect(daily[0]?.createdAt).toBe(day(10).getTime());
    core.close();
  });
});

describe('crash recovery', () => {
  it('reports a crash with an intact database as recovered', () => {
    const dir = tmp();
    new Core(dir, KEY).start(); // never closed: the crash marker stays
    const core = new Core(dir, KEY);
    expect(core.start()).toEqual({ state: 'recovered' });
    core.close();
    expect(new Core(dir, KEY).start()).toEqual({ state: 'ok' });
  });

  it('offers the latest backup when the database is damaged, and restoring it fixes the app', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    addMessage(dir, 'saved');
    const backup = core.handle({ cmd: 'backup.create' });
    core.close();
    writeFileSync(join(dir, 'orquel.db'), Buffer.alloc(8192, 7));
    writeFileSync(join(dir, 'core.running'), '1');

    const after = new Core(dir, KEY);
    expect(after.start()).toEqual({ state: 'corrupt', latestBackup: backup.id });
    expect(() => after.handle({ cmd: 'backup.create' })).toThrow('not-ready');
    after.handle({ cmd: 'backup.restore', id: backup.id });
    expect(after.handle({ cmd: 'app.recoveryStatus' }).state).not.toBe('corrupt');
    expect(count(dir, 'messages')).toBe(1);
    expect(readdirSync(dir).some((f) => f.startsWith('orquel.db.damaged-'))).toBe(true);
    after.close();
  });

  it('survives the process being killed in the middle of writes', async () => {
    const dir = tmp();
    new Core(dir, KEY).start();
    // Same pragmas as openDb; every transaction inserts 10 rows, so a torn write would break n % 10.
    const child = spawn(
      process.execPath,
      [
        '-e',
        `const Database = require(process.argv[2]);
         const db = new Database(process.argv[1]);
         db.pragma("hexkey = '${KEY}'");
         db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL');
         db.exec("INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at) VALUES ('c1','t',0,0)");
         const ins = db.prepare("INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, 'c1', 'user', ?, 0)");
         let i = 0; process.stdout.write('go\\n');
         for (;;) { db.exec('BEGIN'); for (let k = 0; k < 10; k++, i++) ins.run('m' + i, 'text ' + i); db.exec('COMMIT'); }`,
        join(dir, 'orquel.db'),
        createRequire(import.meta.url).resolve('better-sqlite3-multiple-ciphers'),
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
    await new Promise((r) => setTimeout(r, 400));
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));

    const core = new Core(dir, KEY);
    expect(core.start().state).toBe('recovered');
    core.close();
    const rows = count(dir, 'messages');
    expect(rows).toBeGreaterThan(0);
    expect(rows % 10).toBe(0);
    const db = dbOf(dir);
    expect(isIntact(db)).toBe(true);
    expect(searchMessages(db, 'text')).not.toHaveLength(0);
    db.close();
  });
});

describe('start fresh and summary', () => {
  it('starts a new database only when the old one is damaged, keeping the damaged file', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    expect(() => core.handle({ cmd: 'app.startFresh' })).toThrow('not-ready');
    core.close();
    writeFileSync(join(dir, 'orquel.db'), Buffer.alloc(8192, 7));
    const after = new Core(dir, KEY);
    expect(after.start().state).toBe('corrupt');
    after.handle({ cmd: 'app.startFresh' });
    expect(after.handle({ cmd: 'app.recoveryStatus' })).toEqual({ state: 'ok' });
    expect(readdirSync(dir).some((f) => f.startsWith('orquel.db.damaged-'))).toBe(true);
    expect(count(dir, 'activity_log')).toBe(1);
    after.close();
  });

  it('reports sizes of the database and the backups', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    const s = core.handle({ cmd: 'storage.summary' });
    expect(s.dataDir).toBe(dir);
    expect(s.databaseBytes).toBeGreaterThan(0);
    expect(s.backupsBytes).toBe(listBackups(dir).reduce((n, b) => n + b.bytes, 0));
    core.close();
  });
});

describe('encryption at rest', () => {
  const plainHeader = (file: string) =>
    readFileSync(file).subarray(0, 15).toString() === 'SQLite format 3';
  const holds = (file: string, text: string) => readFileSync(file).includes(text);

  it('keeps the database and its backups unreadable without the key', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    addMessage(dir, 'secreto muy privado');
    const backup = core.handle({ cmd: 'backup.create' });
    core.close();
    for (const file of [join(dir, 'orquel.db'), join(dir, 'backups', backup.id, 'orquel.db')]) {
      expect(plainHeader(file)).toBe(false);
      expect(holds(file, 'secreto muy privado')).toBe(false);
    }
    expect(() => openDb(join(dir, 'orquel.db'), 'b2'.repeat(32))).toThrow();
    expect(() => openDb(join(dir, 'orquel.db'), "x' ; --")).toThrow('invalid database key');
    // A different key reads as damaged; the file is not touched until the user decides.
    expect(new Core(dir, 'b2'.repeat(32)).start().state).toBe('corrupt');
    expect(count(dir, 'messages')).toBe(1);
  });

  it('encrypts data and backups made before encryption, keeping everything', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    addMessage(dir, 'from the plain days');
    const backup = core.handle({ cmd: 'backup.create' });
    core.close();
    // Turn both files back into plain SQLite, as an older build left them.
    for (const file of [join(dir, 'orquel.db'), join(dir, 'backups', backup.id, 'orquel.db')]) {
      const db = new Database(file);
      db.pragma(`hexkey = '${KEY}'`);
      db.pragma('journal_mode = DELETE');
      db.pragma("hexrekey = ''");
      db.close();
      expect(plainHeader(file)).toBe(true);
    }

    const after = new Core(dir, KEY);
    expect(after.start().state).toBe('ok');
    expect(plainHeader(join(dir, 'orquel.db'))).toBe(false);
    expect(plainHeader(join(dir, 'backups', backup.id, 'orquel.db'))).toBe(false);
    expect(count(dir, 'messages')).toBe(1);
    after.handle({ cmd: 'backup.restore', id: backup.id });
    expect(count(dir, 'messages')).toBe(1);
    after.close();
  });
});

describe('tampered data folder', () => {
  it('rolls back a restore whose backup opens but cannot run the app', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'settings.json'), '{"theme":"night"}');
    const core = new Core(dir, KEY);
    core.start();
    addMessage(dir, 'mine');
    const id = '20261103-000000-manual';
    const planted = join(dir, 'backups', id);
    mkdirSync(planted);
    const db = new Database(join(planted, 'orquel.db'));
    db.pragma(`hexkey = '${KEY}'`);
    db.exec(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER)',
    );
    db.exec("INSERT INTO schema_migrations VALUES (1, 'init', 0); CREATE TABLE victim (x)");
    db.close();
    writeFileSync(join(planted, 'settings.json'), '{"theme":"day"}');
    writeFileSync(
      join(planted, 'manifest.json'),
      JSON.stringify({ format: 1, id, reason: 'manual', createdAt: 5, schemaVersion: 1 }),
    );
    expect(() => core.handle({ cmd: 'backup.restore', id })).toThrow('damaged');
    expect(core.handle({ cmd: 'app.recoveryStatus' }).state).toBe('ok');
    expect(count(dir, 'messages')).toBe(1);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{"theme":"night"}');
    core.close();
  });

  it('ignores a backups junction and opens even when backups is a file', () => {
    const dir = tmp();
    const outside = tmp();
    mkdirSync(join(outside, '20261101-000000-manual'));
    symlinkSync(outside, join(dir, 'backups'), 'junction');
    const core = new Core(dir, KEY);
    expect(core.start().state).toBe('ok');
    expect(core.handle({ cmd: 'backup.list' })).toEqual([]);
    expect(() => core.handle({ cmd: 'backup.create' })).toThrow();
    expect(readdirSync(outside)).toEqual(['20261101-000000-manual']);
    core.close();

    const other = tmp();
    writeFileSync(join(other, 'backups'), 'not a folder');
    const c2 = new Core(other, KEY);
    expect(c2.start().state).toBe('ok');
    expect(hasEncryptedData(other)).toBe(true);
    c2.close();
  });

  it('never re-encrypts a hardlinked file and keeps the WAL of a damaged database', () => {
    const dir = tmp();
    const outside = join(tmp(), 'theirs.db');
    const plain = new Database(outside);
    plain.exec('CREATE TABLE t (x)');
    plain.close();
    const core = new Core(dir, KEY);
    core.start();
    const id = '20261102-000000-manual';
    mkdirSync(join(dir, 'backups', id));
    linkSync(outside, join(dir, 'backups', id, 'orquel.db'));
    writeFileSync(
      join(dir, 'backups', id, 'manifest.json'),
      JSON.stringify({ format: 1, id, reason: 'manual', createdAt: 5, schemaVersion: 1 }),
    );
    core.close();
    new Core(dir, KEY).close();
    expect(readFileSync(outside).subarray(0, 15).toString()).toBe('SQLite format 3');

    writeFileSync(join(dir, 'orquel.db-wal'), 'last writes');
    setAsideDamaged(dir);
    expect(readdirSync(dir).some((f) => f.startsWith('orquel.db-wal.damaged-'))).toBe(true);
  });
});

describe('deleting backups', () => {
  it('deletes manual backups only', () => {
    const dir = tmp();
    const core = new Core(dir, KEY);
    core.start();
    const manual = core.handle({ cmd: 'backup.create' });
    const daily = listBackups(dir).find((b) => b.reason === 'daily');
    if (!daily) throw new Error('no daily backup');
    // A link planted inside the folder is removed as a link; what it points to is kept.
    const outside = tmp();
    writeFileSync(join(outside, 'canary.txt'), 'keep me');
    symlinkSync(outside, join(dir, 'backups', manual.id, 'link'), 'junction');
    expect(core.handle({ cmd: 'backup.delete', id: manual.id })).toBeNull();
    expect(existsSync(join(dir, 'backups', manual.id))).toBe(false);
    expect(readFileSync(join(outside, 'canary.txt'), 'utf8')).toBe('keep me');
    expect(() => core.handle({ cmd: 'backup.delete', id: manual.id })).toThrow('not-found');
    expect(() => core.handle({ cmd: 'backup.delete', id: daily.id })).toThrow('not-found');
    expect(existsSync(join(dir, 'backups', daily.id))).toBe(true);
    core.close();
  });
});

describe('activity log', () => {
  it('keeps 90 days', () => {
    const db = dbOf(tmp());
    migrate(db);
    const now = Date.UTC(2026, 11, 1);
    logActivity(db, { kind: 'x', actor: 'app', summary: 'old' }, now - 91 * 86_400_000);
    logActivity(
      db,
      { kind: 'x', actor: 'app', summary: 'new', data: { n: 1 } },
      now - 89 * 86_400_000,
    );
    expect(pruneActivity(db, undefined, now)).toBe(1);
    expect(db.prepare('SELECT summary, data FROM activity_log').all()).toEqual([
      { summary: 'new', data: '{"n":1}' },
    ]);
  });
});

it('does not leave a crash marker after a clean close', () => {
  const dir = tmp();
  const core = new Core(dir, KEY);
  core.start();
  core.close();
  expect(existsSync(join(dir, 'core.running'))).toBe(false);
});
