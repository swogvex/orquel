import { readFile, rename, writeFile } from 'node:fs/promises';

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
    await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await rename(tmp, file);
  };
  const next = (queues.get(file) ?? Promise.resolve()).then(write, write);
  queues.set(file, next);
  return next;
}
