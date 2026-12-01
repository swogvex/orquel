import { open, readFile, rename, rm } from 'node:fs/promises';

/** Parsed JSON from `file`, or undefined when it is missing or unreadable. */
export async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

const queues = new Map<string, Promise<void>>();

/** Writes through a temp file + rename so a crash never leaves a half-written file; writes per file run in order. */
export function writeJson(file: string, data: unknown): Promise<void> {
  const write = async () => {
    const tmp = `${file}.tmp`;
    // fsync before rename, so after a power cut the file is the old or the new version, never empty.
    // A fresh file, never an existing one: a planted hardlink at .tmp must not be written through.
    await rm(tmp, { force: true });
    const handle = await open(tmp, 'wx');
    try {
      await handle.writeFile(JSON.stringify(data, null, 2), 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, file);
  };
  const next = (queues.get(file) ?? Promise.resolve()).then(write, write);
  queues.set(file, next);
  return next;
}
