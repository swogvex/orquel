import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTrialMark, parseMark } from './trial';

describe('trial mark', () => {
  it('reads what reg.exe prints and refuses anything else', () => {
    const printed =
      '\r\nHKEY_CURRENT_USER\\Software\\orquel\r\n    Trial    REG_SZ    100 200\r\n\r\n';
    expect(parseMark(printed)).toEqual({ started: 100, seen: 200 });
    for (const bad of ['', '100', '100 x', '-5 200', '0 0', '100 200 300x', '1e9 2e9'])
      expect(parseMark(bad), bad).toBeNull();
  });

  it('keeps the mark, and does not write again for every check', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'orquel-trial-')), 'mark');
    const mark = createTrialMark(file);
    expect(await mark.read()).toBeNull();
    await mark.write({ started: 1000, seen: 1000 });
    await mark.write({ started: 1000, seen: 2000 });
    expect(readFileSync(file, 'utf8')).toBe('1000 1000');
    await mark.write({ started: 1000, seen: 4_000_000 });
    expect(await createTrialMark(file).read()).toEqual({ started: 1000, seen: 4_000_000 });
  });
});
