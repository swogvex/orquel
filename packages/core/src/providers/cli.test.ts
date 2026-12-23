import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLI_OFF } from '@orquel/ipc-contract';
import { openSignIn, STALE_RUN_MS, sweepRunFolders } from './cli';
import { createAdapters } from './service';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('run folder sweep', () => {
  it('removes only our own run folders, and only stale ones', () => {
    const root = mkdtempSync(join(tmpdir(), 'orquel-sweep-'));
    roots.push(root);
    const old = (Date.now() - STALE_RUN_MS - 60_000) / 1000;
    for (const name of [
      'vibe-AbC123',
      'antigravity-x9Y8z7',
      'fresh-Qw3rTy',
      'user-notes',
      'kimi-abc',
    ])
      mkdirSync(join(root, name));
    writeFileSync(join(root, 'vibe-AbC123', 'hello.txt'), 'hi');
    writeFileSync(join(root, 'plain.txt'), 'keep');
    for (const name of ['vibe-AbC123', 'antigravity-x9Y8z7', 'user-notes', 'kimi-abc'])
      utimesSync(join(root, name), old, old);
    sweepRunFolders(root);
    expect(readdirSync(root).sort()).toEqual([
      'fresh-Qw3rTy',
      'kimi-abc',
      'plain.txt',
      'user-notes',
    ]);
  });

  it('a missing folder is not an error', () => {
    expect(() => sweepRunFolders(join(tmpdir(), 'orquel-no-such-folder'))).not.toThrow();
  });
});

describe('plans whose terms keep them out', () => {
  it('are never started nor signed in to', async () => {
    const adapters = createAdapters();
    for (const id of CLI_OFF) {
      await expect(adapters[id].listModels(null)).rejects.toThrow('unavailable');
      expect(() => openSignIn(id)).toThrow('bad_request');
    }
  });
});
