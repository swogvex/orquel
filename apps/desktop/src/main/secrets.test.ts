import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSecretStore, type Cipher } from './secrets';

// Reversible stand-in for DPAPI: enough to prove the file never holds the plain value.
const fakeCipher = (available = true): Cipher => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString(),
});
const file = () => join(mkdtempSync(join(tmpdir(), 'orquel-secrets-')), 'secrets.json');

describe('secret store', () => {
  it('round-trips values without writing them in plain text', async () => {
    const path = file();
    const store = createSecretStore(path, fakeCipher());
    await store.set('anthropic:work', 'sk-ant-secret-123');
    expect(await store.get('anthropic:work')).toBe('sk-ant-secret-123');
    expect(await store.has('anthropic:work')).toBe(true);
    expect(readFileSync(path, 'utf8')).not.toContain('sk-ant-secret-123');
    await store.delete('anthropic:work');
    expect(await store.get('anthropic:work')).toBeUndefined();
  });

  it('keeps every value when several are saved at once', async () => {
    const store = createSecretStore(file(), fakeCipher());
    await Promise.all(['a', 'b', 'c', 'd'].map((id) => store.set(id, `v-${id}`)));
    expect(await Promise.all(['a', 'b', 'c', 'd'].map((id) => store.get(id)))).toEqual([
      'v-a',
      'v-b',
      'v-c',
      'v-d',
    ]);
  });

  it('refuses to store when encryption is unavailable', async () => {
    const store = createSecretStore(file(), fakeCipher(false));
    await expect(store.set('openai:main', 'sk-x')).rejects.toThrow('encryption unavailable');
  });

  it('rejects bad ids and empty or huge values', async () => {
    const store = createSecretStore(file(), fakeCipher());
    await expect(store.set('../x', 'v')).rejects.toThrow('invalid secret id');
    await expect(store.set('a', '')).rejects.toThrow('invalid secret');
    await expect(store.set('a', 'x'.repeat(20_000))).rejects.toThrow('invalid secret');
  });

  it('returns undefined when a value can no longer be decrypted', async () => {
    const path = file();
    await createSecretStore(path, fakeCipher()).set('k', 'v');
    const broken = {
      ...fakeCipher(),
      decryptString: () => {
        throw new Error('dpapi');
      },
    };
    expect(await createSecretStore(path, broken).get('k')).toBeUndefined();
  });
});
