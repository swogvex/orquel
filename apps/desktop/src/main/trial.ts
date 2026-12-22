import { TrialMark } from '@orquel/ipc-contract';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Turned on by the launch version: until then the beta is open and no trial starts. */
export const LAUNCHED = false;

const KEY = 'HKCU\\Software\\orquel';
const NAME = 'Trial';

/** `<started> <seen>` in ms; anything else (missing, edited) is no mark. */
export function parseMark(text: string): TrialMark | null {
  const m = /(?:^|\s)(\d{1,15}) (\d{1,15})\s*$/.exec(text);
  const mark = m && TrialMark.safeParse({ started: Number(m[1]), seen: Number(m[2]) });
  return mark?.success ? mark.data : null;
}

/** Windows' own reg.exe by full path, arguments as a list, nothing from the user in them. */
const reg = (args: string[]) =>
  new Promise<string>((resolve) => {
    const exe = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe');
    execFile(exe, args, { windowsHide: true, timeout: 10_000 }, (error, out) =>
      resolve(error ? '' : out),
    );
  });

/**
 * The trial's second copy, outside the data folder, so deleting the data does not start it again.
 * It survives uninstalling and is described in PRIVACY.md. `testFile` replaces the registry in tests.
 */
export function createTrialMark(testFile?: string) {
  let known: TrialMark | null | undefined;
  return {
    async read(): Promise<TrialMark | null> {
      known ??= parseMark(
        testFile
          ? await readFile(testFile, 'utf8').catch(() => '')
          : await reg(['query', KEY, '/v', NAME]),
      );
      return known;
    },
    /** Written when the start moves or a new hour is seen, not on every check. */
    async write(mark: TrialMark): Promise<void> {
      if (known && known.started === mark.started && mark.seen - known.seen < 3_500_000) return;
      known = mark;
      const text = `${mark.started} ${mark.seen}`;
      if (testFile) await writeFile(testFile, text);
      else await reg(['add', KEY, '/v', NAME, '/t', 'REG_SZ', '/d', text, '/f']);
    },
  };
}
