import { BackupId, BackupInfo, type BackupReason } from '@orquel/ipc-contract';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { DB_FILE } from './files';
import { encryptIfPlain, isIntact, latestVersion, openDb, schemaVersion, type Db } from './db';

export { DB_FILE } from './files';
export const SETTINGS_FILE = 'settings.json';
const MANIFEST = 'manifest.json';
const KEEP_PER_REASON = 7;

/** Temp file + fsync + rename, so a crash leaves either the old file or the new one. */
export function writeFileAtomic(
  file: string,
  data: string | Uint8Array,
  tmp = `${file}.tmp`,
): void {
  // A fresh file, never an existing one: a planted hardlink at .tmp must not be written through.
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, 'wx');
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

const backupsDir = (dataDir: string) => join(dataDir, 'backups');
const isRealDir = (dir: string) => {
  try {
    return lstatSync(dir).isDirectory();
  } catch {
    return false;
  }
};
const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (t: Date) =>
  `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;

/** Bytes of the live database (with its WAL files) and of all backups. */
export function storageBytes(dataDir: string) {
  const size = (f: string) => (existsSync(f) ? statSync(f).size : 0);
  const live = join(dataDir, DB_FILE);
  return {
    databaseBytes: size(live) + size(`${live}-wal`) + size(`${live}-shm`),
    backupsBytes: listBackups(dataDir).reduce((sum, b) => sum + b.bytes, 0),
  };
}

/** Moves a damaged database (and its WAL files) aside, keeping it for later inspection. */
export function setAsideDamaged(dataDir: string): void {
  const live = join(dataDir, DB_FILE);
  const stamp = Date.now();
  // The WAL may still hold the last writes, so it is kept next to the damaged file, not deleted.
  for (const suffix of ['', '-wal', '-shm'])
    if (existsSync(live + suffix)) renameSync(live + suffix, `${live}${suffix}.damaged-${stamp}`);
}

function dirBytes(dir: string): number {
  return readdirSync(dir).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
}

/**
 * Snapshot of the database (VACUUM INTO, consistent while the app keeps running) plus settings.json.
 * Never includes secrets: they live in the OS-protected secrets file, which is not copied.
 */
export function createBackup(
  db: Db,
  dataDir: string,
  reason: BackupReason,
  now = new Date(),
): BackupInfo {
  mkdirSync(backupsDir(dataDir), { recursive: true });
  if (!isRealDir(backupsDir(dataDir))) throw new Error('backups is not a real folder');
  let t = now.getTime();
  let id = `${stamp(new Date(t))}-${reason}`;
  while (existsSync(join(backupsDir(dataDir), id)))
    id = `${stamp(new Date((t += 1000)))}-${reason}`;

  const partial = join(backupsDir(dataDir), `.${id}.partial`);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial);
  db.prepare('VACUUM INTO ?').run(join(partial, DB_FILE));
  const settings = join(dataDir, SETTINGS_FILE);
  if (existsSync(settings)) copyFileSync(settings, join(partial, SETTINGS_FILE));
  const info: BackupInfo = {
    id: BackupId.parse(id),
    reason,
    createdAt: now.getTime(),
    schemaVersion: schemaVersion(db),
    bytes: 0,
  };
  writeFileAtomic(join(partial, MANIFEST), JSON.stringify({ format: 1, ...info }, null, 2));
  info.bytes = dirBytes(partial);
  renameSync(partial, join(backupsDir(dataDir), id));
  return info;
}

/** Reads a backup's manifest; undefined when the folder is not a complete backup of ours. */
function readBackup(dataDir: string, id: string): BackupInfo | undefined {
  if (!BackupId.safeParse(id).success) return undefined;
  const dir = join(backupsDir(dataDir), id);
  try {
    // Only real folders and files: a junction or symlink could point pruning or restore outside backups/.
    if (!lstatSync(dir).isDirectory()) return undefined;
    if (![MANIFEST, DB_FILE].every((f) => lstatSync(join(dir, f)).isFile())) return undefined;
    const raw = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Record<string, unknown>;
    const parsed = BackupInfo.safeParse({
      id: raw['id'],
      reason: raw['reason'],
      createdAt: raw['createdAt'],
      schemaVersion: raw['schemaVersion'],
      bytes: dirBytes(dir),
    });
    return parsed.success && parsed.data.id === id ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Complete backups, newest first. */
export function listBackups(dataDir: string): BackupInfo[] {
  // A junction or a file named backups: nothing is listed, so nothing outside can be pruned or deleted.
  if (!isRealDir(backupsDir(dataDir))) return [];
  return readdirSync(backupsDir(dataDir))
    .map((name) => readBackup(dataDir, name))
    .filter((b): b is BackupInfo => b !== undefined)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

/** Keeps the newest 7 automatic backups per reason; manual backups are only removed by the user. */
export function pruneBackups(dataDir: string): void {
  const seen = new Map<BackupReason, number>();
  for (const b of listBackups(dataDir)) {
    if (b.reason === 'manual') continue;
    const n = (seen.get(b.reason) ?? 0) + 1;
    seen.set(b.reason, n);
    if (n > KEEP_PER_REASON)
      rmSync(join(backupsDir(dataDir), b.id), { recursive: true, force: true });
  }
}

/** Encrypts backups made before the database was encrypted. A backup that fails stays as it was. */
export function encryptPlainBackups(dataDir: string, key: string): void {
  for (const b of listBackups(dataDir)) {
    try {
      encryptIfPlain(join(backupsDir(dataDir), b.id, DB_FILE), key);
    } catch (error) {
      console.error(`could not encrypt backup ${b.id}`, error);
    }
  }
}

/** Deletes one manual backup folder; automatic ones are rotated by the app. */
export function deleteBackup(dataDir: string, id: string): boolean {
  // readBackup only accepts a real folder of ours, so this never follows a link out of backups/.
  if (readBackup(dataDir, id)?.reason !== 'manual') return false;
  rmSync(join(backupsDir(dataDir), id), { recursive: true, force: true });
  return true;
}

/** Throws unless the backup is complete, intact, opens with this key and is not from a newer app. */
export function verifyBackup(dataDir: string, id: string, key: string): void {
  if (!readBackup(dataDir, id)) throw new Error('backup not found');
  const check = openDb(join(backupsDir(dataDir), id, DB_FILE), key, { readOnly: true });
  try {
    if (!isIntact(check)) throw new Error('backup is damaged');
    if (schemaVersion(check) > latestVersion()) throw new Error('backup is from a newer app');
  } finally {
    check.close();
  }
}

/**
 * Replaces the live database and settings with a backup. The database must be closed.
 * The backup is checked first; a damaged live database is moved aside instead of deleted.
 */
export function restoreBackup(
  dataDir: string,
  id: string,
  key: string,
  options: { liveIsCorrupt: boolean },
): void {
  verifyBackup(dataDir, id, key);
  const source = join(backupsDir(dataDir), id);

  const live = join(dataDir, DB_FILE);
  const staged = `${live}.restoring`;
  copyFileSync(join(source, DB_FILE), staged);
  const fd = openSync(staged, 'r+');
  fsyncSync(fd);
  closeSync(fd);
  if (options.liveIsCorrupt) setAsideDamaged(dataDir);
  else for (const suffix of ['-wal', '-shm']) rmSync(live + suffix, { force: true });
  renameSync(staged, live);

  const settings = join(source, SETTINGS_FILE);
  // Only a real file: a link here could make restore copy some other file into settings.json.
  if (existsSync(settings) && lstatSync(settings).isFile())
    writeFileAtomic(join(dataDir, SETTINGS_FILE), readFileSync(settings));
}
