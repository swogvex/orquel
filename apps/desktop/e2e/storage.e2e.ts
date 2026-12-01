import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrquelApi } from '../src/shared/ipc';

const MAIN = join(__dirname, '../out/main/index.js');
const freshDir = () => mkdtempSync(join(tmpdir(), 'orquel-e2e-'));

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  return { app, page };
}
const api = <T>(page: Page, fn: (o: OrquelApi) => Promise<T>) =>
  page.evaluate(`(${fn.toString()})(window.orquel)`) as Promise<T>;

test('creates the database and a daily backup, and exits cleanly', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  expect(await api(page, (o) => o.app.recoveryStatus())).toEqual({ state: 'ok' });
  await expect
    .poll(() => api(page, (o) => o.backup.list()).then((l) => l.map((b) => b.reason)))
    .toEqual(['daily']);
  expect(existsSync(join(dir, 'orquel.db'))).toBe(true);
  expect(existsSync(join(dir, 'core.running'))).toBe(true);
  await app.close();
  expect(existsSync(join(dir, 'core.running'))).toBe(false);
});

test('rejects malformed backup commands from the page', async () => {
  const { app, page } = await launch(freshDir());
  for (const bad of ['../orquel.db', '20261201-000000-daily/../../x', 42, { id: 'x' }])
    await expect(
      page.evaluate(`window.orquel.backup.restore(${JSON.stringify(bad)})`),
    ).rejects.toThrow();
  await app.close();
});

test('reports a crash at the next start', async () => {
  const dir = freshDir();
  const first = await launch(dir);
  await expect.poll(() => existsSync(join(dir, 'orquel.db'))).toBe(true);
  first.app.process().kill('SIGKILL');
  await new Promise((r) => first.app.process().once('exit', r));

  const { app, page } = await launch(dir);
  expect(await api(page, (o) => o.app.recoveryStatus())).toEqual({ state: 'recovered' });
  await app.close();
});

test('restores a backup and restarts the app', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  const manual = await api(page, (o) => o.backup.create());
  const closed = new Promise((r) => app.process().once('exit', r));
  await page.evaluate(`window.orquel.backup.restore(${JSON.stringify(manual.id)})`);
  await closed;
  // The relaunched instance is not attached to Playwright; stop it before reopening the same data.
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${dir}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ]);
  const reasons = readdirSync(join(dir, 'backups')).map((n) => n.split('-').at(-1));
  expect(reasons).toEqual(expect.arrayContaining(['daily', 'manual', 'restore']));
});
