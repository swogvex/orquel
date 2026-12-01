import { readJson, writeJson } from './store';

/** The part of Electron's safeStorage we use (DPAPI on Windows: tied to the signed-in Windows user). */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
}

const ID = /^[a-z0-9][a-z0-9:._-]{0,127}$/;
const MAX_SECRET = 16 * 1024;

/**
 * API keys and tokens, encrypted one by one in `secrets.json` (format 1: { format, entries: { id: base64 } }).
 * Lives in main only: the core and the renderer never see the file or the cipher. Backups skip it.
 * Refuses to store anything when encryption is unavailable instead of falling back to plain text.
 */
export function createSecretStore(file: string, cipher: Cipher) {
  const load = async (): Promise<Record<string, string>> => {
    const raw = (await readJson(file)) as { format?: unknown; entries?: unknown } | undefined;
    if (raw?.format !== 1 || typeof raw.entries !== 'object' || raw.entries === null) return {};
    return Object.fromEntries(
      Object.entries(raw.entries).filter(([id, v]) => ID.test(id) && typeof v === 'string'),
    ) as Record<string, string>;
  };
  const save = (entries: Record<string, string>) => writeJson(file, { format: 1, entries });
  // Read-modify-write runs one at a time, so two concurrent changes cannot drop each other.
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
  const check = (id: string) => {
    if (!ID.test(id)) throw new Error('invalid secret id');
  };

  return {
    async set(id: string, value: string): Promise<void> {
      check(id);
      if (!value || value.length > MAX_SECRET) throw new Error('invalid secret');
      if (!cipher.isEncryptionAvailable()) throw new Error('encryption unavailable');
      const sealed = cipher.encryptString(value).toString('base64');
      await exclusive(async () => save({ ...(await load()), [id]: sealed }));
    },
    /** The plain value, or undefined when missing or no longer decryptable (e.g. another Windows user). */
    async get(id: string): Promise<string | undefined> {
      check(id);
      const stored = (await load())[id];
      if (stored === undefined || !cipher.isEncryptionAvailable()) return undefined;
      try {
        return cipher.decryptString(Buffer.from(stored, 'base64'));
      } catch {
        return undefined;
      }
    },
    async has(id: string): Promise<boolean> {
      check(id);
      return id in (await load());
    },
    async delete(id: string): Promise<void> {
      check(id);
      await exclusive(async () => {
        const entries = await load();
        if (!(id in entries)) return;
        await save(Object.fromEntries(Object.entries(entries).filter(([key]) => key !== id)));
      });
    },
  };
}
