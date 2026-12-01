import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

// File checks only, no SQLite: main imports this without loading the native database module.

export const DB_FILE = 'orquel.db';

/** True when the file starts with the plain SQLite header (written before encryption existed). */
export function isPlain(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(16);
    return readSync(fd, head, 0, 16, 0) === 16 && head.toString('latin1') === 'SQLite format 3\0';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** True when the live database or any backup file is already encrypted, so its key must be kept. */
export function hasEncryptedData(dataDir: string): boolean {
  const backups = join(dataDir, 'backups');
  let ids: string[] = [];
  try {
    ids = readdirSync(backups);
  } catch {
    // missing, or not a folder: only the live database counts
  }
  const files = [join(dataDir, DB_FILE), ...ids.map((id) => join(backups, id, DB_FILE))];
  return files.some((f) => {
    try {
      return statSync(f).isFile() && statSync(f).size > 0 && !isPlain(f);
    } catch {
      return false;
    }
  });
}
