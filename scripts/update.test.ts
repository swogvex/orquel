import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { verifyUpdate } from '../apps/desktop/src/main/update-signature';

it('scripts/update.mjs makes one key and signs a release the app accepts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-update-'));
  const dist = join(dir, 'dist');
  const notes = join(dir, 'notes');
  mkdirSync(dist);
  mkdirSync(notes);
  writeFileSync(join(dir, 'key.ts'), "export const UPDATE_PUBLIC_KEY = '';\n");
  const run = (...args: string[]) => {
    try {
      return execFileSync(
        process.execPath,
        ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', join(__dirname, 'update.mjs'), ...args],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            ORQUEL_ISSUER_DIR: join(dir, 'issuer'),
            ORQUEL_ISSUER_PASSPHRASE: 'correct horse battery',
            ORQUEL_PUBLIC_KEY_FILE: join(dir, 'key.ts'),
            ORQUEL_NOTES_DIR: notes,
          },
        },
      );
    } catch (error) {
      return String((error as { stderr?: string }).stderr);
    }
  };
  expect(run('sign', dist)).toContain('no update key yet');
  expect(run('keygen')).toContain('BACK UP');
  expect(run('keygen')).toContain('already exists');
  const publicKey = /'(.+)'/.exec(readFileSync(join(dir, 'key.ts'), 'utf8'))?.[1] ?? '';

  const version = '1.0.0-beta.2';
  const url = `orquel-setup-${version}.exe`;
  const sha512 = createHash('sha512').update('installer').digest('base64');
  const yml = join(dist, 'latest.yml');
  writeFileSync(join(dist, url), 'installer');
  writeFileSync(yml, `version: ${version}\nfiles:\n  - url: ${url}\n    sha512: ${sha512}\n`);
  expect(run('sign', dist)).toContain('not found');
  writeFileSync(join(notes, `${version}.en.md`), '- "quotes" & more\n');
  writeFileSync(join(notes, `${version}.es.md`), '- más\n');
  expect(run('sign', dist)).toContain('signed');
  expect(run('sign', dist)).toContain('signed'); // again: the line is replaced, not doubled

  const lines = readFileSync(yml, 'utf8').match(/^orquel: .*$/gm) ?? [];
  expect(lines).toHaveLength(1);
  const orquel: unknown = JSON.parse((lines[0] ?? '').slice('orquel: '.length));
  expect(verifyUpdate({ version, files: [{ url, sha512 }], orquel }, publicKey)?.notes).toEqual({
    en: '- "quotes" & more',
    es: '- más',
  });

  writeFileSync(join(dist, url), 'swapped');
  expect(run('sign', dist)).toContain('another installer');
});
