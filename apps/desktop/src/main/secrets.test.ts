import { linkSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSecretStore, databaseKey, type Cipher } from './secrets';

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

  it('binds each value to its id: a copied slot does not open', async () => {
    const path = file();
    const store = createSecretStore(path, fakeCipher());
    await store.set('core:database-key', 'db-key');
    await store.set('account:a', 'sk-a');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    expect(raw.format).toBe(2);
    raw.entries['account:a'] = raw.entries['core:database-key'];
    writeFileSync(path, JSON.stringify(raw));
    expect(await store.get('account:a')).toBeUndefined();
    expect(await store.get('core:database-key')).toBe('db-key');
  });

  it('upgrades a format-1 file in place and keeps every value', async () => {
    const path = file();
    const c = fakeCipher();
    const legacy = (v: string) => c.encryptString(v).toString('base64');
    writeFileSync(
      path,
      JSON.stringify({ format: 1, entries: { a: legacy('va'), b: legacy('vb') } }),
    );
    const store = createSecretStore(path, c);
    expect(await store.get('a')).toBe('va'); // format 1 still reads before the upgrade
    await store.upgrade();
    expect(JSON.parse(readFileSync(path, 'utf8')).format).toBe(2);
    expect([await store.get('a'), await store.get('b')]).toEqual(['va', 'vb']);
  });

  it('leaves a format-1 file untouched when one value cannot be decrypted', async () => {
    const path = file();
    const c = fakeCipher();
    const before = JSON.stringify({
      format: 1,
      entries: { a: c.encryptString('va').toString('base64'), b: 'not-sealed' },
    });
    writeFileSync(path, before);
    const picky = {
      ...c,
      decryptString: (b: Buffer) => {
        const plain = c.decryptString(b);
        if (plain !== 'va') throw new Error('dpapi');
        return plain;
      },
    };
    await createSecretStore(path, picky).upgrade();
    expect(readFileSync(path, 'utf8')).toBe(before);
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

const now = { hasEncryptedData: false, durable: () => Promise.resolve() };

describe('damaged secrets file', () => {
  it('is never overwritten when it exists but cannot be read', async () => {
    for (const bad of ['{"format":3,"entries":{"core:database-key":"x"}}', '{"format":1,"entr']) {
      const path = file();
      writeFileSync(path, bad);
      const store = createSecretStore(path, fakeCipher());
      await expect(store.set('openai:main', 'sk-x')).rejects.toThrow('unreadable');
      await expect(store.delete('openai:main')).rejects.toThrow('unreadable');
      expect(await store.get('core:database-key')).toBeUndefined();
      expect(readFileSync(path, 'utf8')).toBe(bad);
    }
  });

  it('does not write through a hardlink planted at the temp file', async () => {
    const path = file();
    const outside = join(mkdtempSync(join(tmpdir(), 'orquel-outside-')), 'notes.txt');
    writeFileSync(outside, 'keep me');
    linkSync(outside, `${path}.tmp`);
    await createSecretStore(path, fakeCipher()).set('a', 'b');
    expect(readFileSync(outside, 'utf8')).toBe('keep me');
  });
});

describe('database key', () => {
  it('creates a random 256-bit key once and keeps returning it', async () => {
    const path = file();
    const key = await databaseKey(createSecretStore(path, fakeCipher()), now);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await databaseKey(createSecretStore(path, fakeCipher()), now)).toBe(key);
    expect(await databaseKey(createSecretStore(file(), fakeCipher()), now)).not.toBe(key);
  });

  it('waits until a new key is durable before handing it out', async () => {
    let saved = false;
    const key = databaseKey(createSecretStore(file(), fakeCipher()), {
      hasEncryptedData: false,
      durable: () => new Promise<void>((r) => setTimeout(() => ((saved = true), r()), 50)),
    });
    expect(saved).toBe(false);
    await key;
    expect(saved).toBe(true);
  });

  it('never replaces a stored key it cannot decrypt while encrypted data exists', async () => {
    const path = file();
    await databaseKey(createSecretStore(path, fakeCipher()), now);
    const before = readFileSync(path, 'utf8');
    const otherUser: Cipher = {
      ...fakeCipher(),
      decryptString: () => {
        throw new Error('wrong user');
      },
    };
    const locked = { hasEncryptedData: true, durable: now.durable };
    expect(await databaseKey(createSecretStore(path, otherUser), locked)).toBeNull();
    expect(readFileSync(path, 'utf8')).toBe(before);
    // Even with the entry gone (or secrets.json unreadable), encrypted data means: never write a new key.
    expect(await databaseKey(createSecretStore(file(), fakeCipher()), locked)).toBeNull();
    // A key lost before any data used it (crash in the first seconds) is simply replaced.
    expect(await databaseKey(createSecretStore(path, otherUser), now)).toMatch(/^[0-9a-f]{64}$/);
  });
});
