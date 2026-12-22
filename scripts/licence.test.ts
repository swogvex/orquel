import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyLicence } from '../apps/desktop/src/main/licence';

const script = join(__dirname, 'licence.mjs');

function run(dir: string, args: string[], passphrase = 'correct horse battery') {
  try {
    const stdout = execFileSync(
      process.execPath,
      ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', script, ...args],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ORQUEL_ISSUER_DIR: join(dir, 'issuer'),
          ORQUEL_ISSUER_PASSPHRASE: passphrase,
          ORQUEL_PUBLIC_KEY_FILE: join(dir, 'key.ts'),
        },
      },
    );
    return { ok: true, out: stdout.trim() };
  } catch (error) {
    return { ok: false, out: String((error as { stderr?: string }).stderr) };
  }
}

describe('scripts/licence.mjs', () => {
  it('makes a signing key once, issues keys the app accepts and lists them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-licence-'));
    writeFileSync(join(dir, 'key.ts'), "export const LICENCE_PUBLIC_KEY = '';\n");
    expect(run(dir, ['issue']).out).toContain('no signing key yet');
    expect(run(dir, ['keygen'], 'short').out).toContain('at least 12');
    expect(run(dir, ['keygen']).ok).toBe(true);
    const publicKey = /'(.+)'/.exec(readFileSync(join(dir, 'key.ts'), 'utf8'))?.[1] ?? '';
    expect(publicKey).not.toBe('');
    // Never a second key: it would make every key already given out useless.
    expect(run(dir, ['keygen']).out).toContain('already exists');

    const gift = run(dir, ['issue', '--kind', 'gift', '--days', '30', '--note', '=Ana']);
    expect(gift.ok).toBe(true);
    const verified = verifyLicence(gift.out, publicKey);
    expect(verified?.licence.kind).toBe('gift');
    expect(verified?.licence.expires).not.toBeNull();
    expect(verifyLicence(run(dir, ['issue']).out, publicKey)?.licence.expires).toBeNull();

    expect(run(dir, ['issue'], 'wrong passphrase!').out).toContain('wrong passphrase');
    expect(run(dir, ['issue', '--kind', 'free']).out).toContain('--kind');
    expect(run(dir, ['issue', '--until', '2026-02-30']).out).toContain('cannot issue');

    const ledger = readFileSync(join(dir, 'issuer', 'issued.csv'), 'utf8')
      .trim()
      .split('\n');
    expect(ledger).toHaveLength(3); // header + two keys; refused ones leave no line
    expect(ledger[1]).toContain(`"'=Ana"`); // never read as a formula
    expect(ledger[1]).toContain(gift.out);
  });
});
