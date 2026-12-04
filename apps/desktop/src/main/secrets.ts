import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJson } from './store';

/** The part of Electron's safeStorage we use (DPAPI on Windows: tied to the signed-in Windows user). */
export interface Cipher {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
}

const ID = /^[a-z0-9][a-z0-9:._-]{0,127}$/;
const MAX_SECRET = 16 * 1024;

type Format = 1 | 2;

/**
 * API keys and tokens, encrypted one by one in `secrets.json`: { format, entries: { id: base64 } }.
 * Format 2 seals `[id, value]`, so a value copied into another entry's slot no longer opens there;
 * format 1 sealed the bare value and is upgraded in place by `upgrade()`.
 * Lives in main only: the core and the renderer never see the file or the cipher. Backups skip it.
 * Refuses to store anything when encryption is unavailable instead of falling back to plain text.
 */
export function createSecretStore(file: string, cipher: Cipher) {
  // A file that exists but cannot be read is never overwritten: it may hold the only database key.
  const load = async (): Promise<{ format: Format; entries: Record<string, string> }> => {
    const raw = (await readJson(file)) as { format?: unknown; entries?: unknown } | undefined;
    if (raw === undefined && !existsSync(file)) return { format: 2, entries: {} };
    if (
      (raw?.format !== 1 && raw?.format !== 2) ||
      typeof raw.entries !== 'object' ||
      raw.entries === null
    )
      throw new Error('secrets file unreadable');
    const entries = Object.fromEntries(
      Object.entries(raw.entries).filter(([id, v]) => ID.test(id) && typeof v === 'string'),
    ) as Record<string, string>;
    return { format: raw.format, entries };
  };
  const save = (format: Format, entries: Record<string, string>) =>
    writeJson(file, { format, entries });
  const seal = (format: Format, id: string, value: string) =>
    cipher.encryptString(format === 1 ? value : JSON.stringify([id, value])).toString('base64');
  const decrypt = (stored: string) => cipher.decryptString(Buffer.from(stored, 'base64'));
  /** Throws when the value cannot be decrypted; undefined when it belongs to another id. */
  const open = (format: Format, id: string, stored: string): string | undefined => {
    const plain = decrypt(stored);
    if (format === 1) return plain;
    const pair: unknown = JSON.parse(plain);
    return Array.isArray(pair) && pair[0] === id && typeof pair[1] === 'string'
      ? pair[1]
      : undefined;
  };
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
      await exclusive(async () => {
        const { format, entries } = await load();
        await save(format, { ...entries, [id]: seal(format, id, value) });
      });
    },
    /** The plain value, or undefined when missing, bound to another id or no longer decryptable. */
    async get(id: string): Promise<string | undefined> {
      check(id);
      const { format, entries } = await load().catch(() => ({ format: 2 as const, entries: {} }));
      const stored = (entries as Record<string, string>)[id];
      if (stored === undefined || !cipher.isEncryptionAvailable()) return undefined;
      try {
        return open(format, id, stored);
      } catch {
        return undefined;
      }
    },
    async has(id: string): Promise<boolean> {
      check(id);
      return id in (await load().catch(() => ({ entries: {} }))).entries;
    },
    async delete(id: string): Promise<void> {
      check(id);
      await exclusive(async () => {
        const { format, entries } = await load();
        if (!(id in entries)) return;
        await save(
          format,
          Object.fromEntries(Object.entries(entries).filter(([key]) => key !== id)),
        );
      });
    },
    /**
     * Rewrites a format-1 file as format 2. All or nothing: if any value cannot be decrypted (or the
     * file cannot be read) the file stays as it is and keeps working unbound. Never throws.
     */
    async upgrade(): Promise<void> {
      await exclusive(async () => {
        const { format, entries } = await load();
        if (format === 2 || !cipher.isEncryptionAvailable()) return;
        const bound = Object.fromEntries(
          Object.entries(entries).map(([id, stored]) => [id, seal(2, id, decrypt(stored))]),
        );
        await save(2, bound);
      }).catch(() => undefined);
    },
  };
}

const DB_KEY_ID = 'core:database-key';

/**
 * The database key, created on first run. Returns null whenever encrypted data exists but its key
 * cannot be read (missing, unreadable secrets.json, another Windows user): writing a new key would
 * overwrite the old one for good.
 * A new key is only handed out once `durable` resolves, so no data is encrypted with a key that a
 * crash could still lose.
 */
export async function databaseKey(
  store: ReturnType<typeof createSecretStore>,
  { hasEncryptedData, durable }: { hasEncryptedData: boolean; durable: () => Promise<void> },
): Promise<string | null> {
  const key = await store.get(DB_KEY_ID);
  if (key) return key;
  if (hasEncryptedData) return null;
  const fresh = randomBytes(32).toString('hex');
  await store.set(DB_KEY_ID, fresh);
  await durable();
  return fresh;
}

/**
 * On Windows, safeStorage seals values with a key Chromium keeps in "Local State", which it writes
 * ~10 s after creating it. A crash before that loses it, and every value sealed with it. Waits for
 * that file to hold the key (up to `limitMs`, then carries on; the next clean exit writes it too).
 */
export async function chromiumKeySaved(userData: string, limitMs = 20_000): Promise<void> {
  const file = join(userData, 'Local State');
  for (const end = Date.now() + limitMs; Date.now() < end;) {
    const text = await readFile(file, 'utf8').catch(() => '');
    if (text.includes('"os_crypt"')) return;
    await new Promise((r) => setTimeout(r, 500));
  }
}
