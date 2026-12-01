import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readJson, writeJson } from './store';

describe('store', () => {
  it('round-trips JSON and leaves no temp file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orquel-store-'));
    const file = join(dir, 'settings.json');
    await writeJson(file, { theme: 'day' });
    expect(await readJson(file)).toEqual({ theme: 'day' });
    expect(await readdir(dir)).toEqual(['settings.json']);
  });

  it('keeps the last of concurrent writes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orquel-store-'));
    const file = join(dir, 'settings.json');
    await Promise.all([1, 2, 3].map((n) => writeJson(file, { n })));
    expect(await readJson(file)).toEqual({ n: 3 });
  });

  it('returns undefined for missing or corrupt files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orquel-store-'));
    expect(await readJson(join(dir, 'nope.json'))).toBeUndefined();
    await writeFile(join(dir, 'bad.json'), '{oops');
    expect(await readJson(join(dir, 'bad.json'))).toBeUndefined();
  });
});
