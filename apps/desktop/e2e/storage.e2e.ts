import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrquelApi } from '../src/shared/ipc';

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const freshDir = () => mkdtempSync(join(tmpdir(), 'orquel-e2e-'));

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  // First run: storage starts once the new database key is safe on disk (~10 s, see chromiumKeySaved).
  await page.evaluate('window.orquel.app.recoveryStatus()');
  return { app, page };
}
const api = <T>(page: Page, fn: (o: OrquelApi) => Promise<T>) =>
  page.evaluate(`(${fn.toString()})(window.orquel)`) as Promise<T>;
const resize = (app: ElectronApplication, w: number, h: number) =>
  app.evaluate(
    ({ BrowserWindow }, [width, height]) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(width, height),
    [w, h] as const,
  );
// Legacy mode runs inside the page; the default mode opens a new page, which Electron cannot.
const axe = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .setLegacyMode(true)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);

async function openStorage(page: Page) {
  await page.getByRole('button', { name: 'settings' }).click();
  await page
    .getByRole('navigation', { name: 'settings sections' })
    .getByRole('button', { name: 'storage and backups' })
    .click();
  await expect(page.getByRole('heading', { name: 'storage and backups' })).toBeVisible();
}

/** A damaged database (garbage bytes) left behind by a crash. */
function damage(dir: string) {
  writeFileSync(join(dir, 'orquel.db'), Buffer.alloc(8192, 7));
  for (const f of ['orquel.db-wal', 'orquel.db-shm']) writeFileSync(join(dir, f), '');
  writeFileSync(join(dir, 'core.running'), '1');
}

/** Restore and start-fresh relaunch the app outside Playwright; stop that copy before reopening. */
function stopStrays(dir: string) {
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${dir}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ]);
}

test('creates the database and a daily backup, and exits cleanly', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  expect(await api(page, (o) => o.app.recoveryStatus())).toEqual({ state: 'ok' });
  await expect
    .poll(() => api(page, (o) => o.backup.list()).then((l) => l.map((b) => b.reason)))
    .toEqual(['daily']);
  expect(existsSync(join(dir, 'orquel.db'))).toBe(true);
  // Encrypted at rest: no plain SQLite header; the key lives sealed in secrets.json.
  expect(readFileSync(join(dir, 'orquel.db')).subarray(0, 15).toString()).not.toBe(
    'SQLite format 3',
  );
  expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).toContain('core:database-key');
  expect(existsSync(join(dir, 'core.running'))).toBe(true);
  await app.close();
  expect(existsSync(join(dir, 'core.running'))).toBe(false);
});

test('rejects malformed backup commands from the page', async () => {
  const { app, page } = await launch(freshDir());
  for (const bad of ['../orquel.db', '20261201-000000-daily/../../x', 42, { id: 'x' }])
    for (const cmd of ['restore', 'delete'])
      await expect(
        page.evaluate(`window.orquel.backup.${cmd}(${JSON.stringify(bad)})`),
      ).rejects.toThrow();
  // Automatic backups cannot be deleted from the page, only rotated by the app.
  const [daily] = await api(page, (o) => o.backup.list());
  await expect(
    page.evaluate(`window.orquel.backup.delete(${JSON.stringify(daily?.id)})`),
  ).rejects.toThrow();
  // start fresh is refused while the database is healthy
  await expect(page.evaluate('window.orquel.app.startFresh()')).rejects.toThrow();
  await app.close();
});

test('restores a backup and restarts the app', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  const manual = await api(page, (o) => o.backup.create());
  const closed = new Promise((r) => app.process().once('exit', r));
  await page.evaluate(`window.orquel.backup.restore(${JSON.stringify(manual.id)})`);
  await closed;
  stopStrays(dir);
  const reasons = readdirSync(join(dir, 'backups')).map((n) => n.split('-').at(-1));
  expect(reasons).toEqual(expect.arrayContaining(['daily', 'manual', 'restore']));
});

test('storage page lists backups, creates one and confirms before restoring', async () => {
  const { app, page } = await launch(freshDir());
  await openStorage(page);
  const list = page.locator('.backup-list');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText(/\d.* · everything lives in .+/)).toBeVisible();
  await page.getByRole('button', { name: 'back up now' }).click();
  await expect(page.getByRole('status').getByText('backup created')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByText('manual')).toBeVisible();
  // A second manual backup right away is refused with a clear message, and no copy is added.
  await page.getByRole('button', { name: 'back up now' }).click();
  await expect(
    page.getByRole('status').getByText('wait a few seconds before another backup.'),
  ).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await axe(page);

  await list
    .getByRole('button', { name: /^restore the backup from today/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'restore this backup?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'cancel' })).toBeFocused();
  await expect(dialog.getByText(/never api keys/)).toBeVisible();
  await axe(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Only the manual backup offers delete; it asks first, then the row goes away.
  await expect(list.getByRole('button', { name: /^delete the backup/ })).toHaveCount(1);
  await list.getByRole('button', { name: /^delete the backup from today/ }).click();
  const confirm = page.getByRole('dialog', { name: 'delete this backup?' });
  await expect(confirm.getByRole('button', { name: 'cancel' })).toBeFocused();
  await axe(page);
  await confirm.getByRole('button', { name: 'delete backup' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByRole('status').getByText('backup deleted')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list.getByText('manual')).toBeHidden();
  await app.close();
});

test('a database key this windows user cannot open locks the app without touching the data', async () => {
  const dir = freshDir();
  const first = await launch(dir);
  await expect.poll(() => existsSync(join(dir, 'backups'))).toBe(true);
  await first.app.close();
  const secrets = join(dir, 'secrets.json');
  const sealed = JSON.parse(readFileSync(secrets, 'utf8')) as { entries: Record<string, string> };
  sealed.entries['core:database-key'] = Buffer.from('sealed by someone else').toString('base64');
  writeFileSync(secrets, JSON.stringify(sealed));
  const before = readFileSync(join(dir, 'orquel.db'));

  const { app, page } = await launch(dir);
  await expect(page.getByRole('heading', { name: 'your data is locked' })).toBeVisible();
  expect(await api(page, (o) => o.app.recoveryStatus())).toEqual({ state: 'locked' });
  await resize(app, 1280, 800);
  await page.screenshot({ path: join(SHOTS, 'locked-1280.png') });
  await axe(page);
  await openStorage(page);
  await expect(page.locator('.backup-list').getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^restore the backup/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'back up now' })).toBeDisabled();
  await app.close();
  expect(readFileSync(join(dir, 'orquel.db')).equals(before)).toBe(true);
  // The unreadable key is kept, never replaced by a new one.
  expect(readFileSync(secrets, 'utf8')).toContain(sealed.entries['core:database-key']);
});

test('a crash with intact data shows a notice that can be dismissed', async () => {
  const dir = freshDir();
  await launch(dir);
  await expect.poll(() => existsSync(join(dir, 'backups'))).toBe(true);
  // A real crash: every Orquel process dies at once, with no clean shutdown.
  stopStrays(dir);
  // Windows removes Chromium's lock file once the last process is gone.
  await expect.poll(() => existsSync(join(dir, 'lockfile')), { timeout: 20_000 }).toBe(false);

  const { app, page } = await launch(dir);
  const notice = page.getByRole('region', { name: 'the last session did not close properly' });
  await expect(notice).toBeVisible();
  await expect(notice.getByText(/automatic backup from today/)).toBeVisible();
  await resize(app, 1280, 800);
  await page.screenshot({ path: join(SHOTS, 'recovery-notice-1280.png') });
  await axe(page);
  // Buttons brighten on hover, also on the notice's panel background.
  const go = notice.getByRole('button', { name: 'continue' });
  const ink = () => go.evaluate((el) => getComputedStyle(el).color);
  const rest = await ink();
  await notice.screenshot({ path: join(SHOTS, 'notice-continue-rest.png') });
  await go.hover();
  await expect.poll(ink).not.toBe(rest);
  await notice.screenshot({ path: join(SHOTS, 'notice-continue-hover.png') });
  await go.click();
  await expect(notice).toBeHidden();
  await app.close();
});

test('a damaged database blocks the workspace and offers the latest backup', async () => {
  const dir = freshDir();
  const first = await launch(dir);
  await expect.poll(() => existsSync(join(dir, 'backups'))).toBe(true);
  await first.app.close();
  damage(dir);

  const { app, page } = await launch(dir);
  await expect(page.getByRole('heading', { name: 'the database is damaged' })).toBeVisible();
  await resize(app, 1280, 800);
  await page.screenshot({ path: join(SHOTS, 'recovery-damaged-1280.png') });
  await axe(page);
  await page.getByRole('button', { name: 'see all backups' }).click();
  await expect(page.getByRole('heading', { name: 'storage and backups' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'back up now' })).toBeDisabled();
  await page.getByRole('button', { name: 'conversations' }).click();
  await page.getByRole('button', { name: /^restore backup from today/ }).click();
  const closed = new Promise((r) => app.process().once('exit', r));
  await page.getByRole('dialog').getByRole('button', { name: 'restore and restart' }).click();
  await closed;
  stopStrays(dir);
  expect(readdirSync(dir).some((f) => f.startsWith('orquel.db.damaged-'))).toBe(true);

  const again = await launch(dir);
  expect(await api(again.page, (o) => o.app.recoveryStatus())).toEqual({ state: 'ok' });
  await again.app.close();
});

test('a damaged database without backups can start from scratch', async () => {
  const dir = freshDir();
  // A real profile (with its key) whose database got damaged and has no backups left.
  await (await launch(dir)).app.close();
  rmSync(join(dir, 'backups'), { recursive: true, force: true });
  damage(dir);
  const { app, page } = await launch(dir);
  await expect(page.getByText('there is no backup to restore.')).toBeVisible();
  await resize(app, 1280, 800);
  await page.getByRole('button', { name: 'start from scratch' }).click();
  const dialog = page.getByRole('dialog', { name: 'start from scratch?' });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'recovery-fresh-dialog-1280.png') });
  await axe(page);
  const closed = new Promise((r) => app.process().once('exit', r));
  await dialog.getByRole('button', { name: 'start from scratch and restart' }).click();
  await closed;
  stopStrays(dir);
  expect(readdirSync(dir).some((f) => f.startsWith('orquel.db.damaged-'))).toBe(true);
  const again = await launch(dir);
  expect(await api(again.page, (o) => o.app.recoveryStatus())).toEqual({ state: 'ok' });
  await again.app.close();
});

// Visual baseline for the design review (not pixel-compared).
for (const [w, h] of [
  [960, 640],
  [1280, 800],
  [1920, 1080],
] as const) {
  test(`storage screenshots at ${w}x${h}`, async () => {
    const { app, page } = await launch(freshDir());
    await resize(app, w, h);
    await openStorage(page);
    // On a busy machine the first start's daily backup can take a while: wait for it, as a person would.
    await expect(page.locator('.backup-list').getByRole('listitem')).toHaveCount(1, {
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'back up now' }).click();
    await expect(page.locator('.backup-list').getByRole('listitem')).toHaveCount(2);
    // Main and side column titles share one line when side by side.
    const tops = await page
      .locator('.section-head .section-title')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
    if (w >= 1280) expect(Math.abs((tops[0] ?? 0) - (tops[2] ?? 1))).toBeLessThanOrEqual(0.5);
    await page.screenshot({ path: join(SHOTS, `${w}-night-storage.png`) });
    await page.getByRole('button', { name: 'appearance' }).click();
    await page.getByRole('radiogroup', { name: 'theme' }).getByText('day').click();
    await page.getByRole('button', { name: 'storage and backups' }).click();
    await expect(page.locator('.backup-list').getByRole('listitem')).toHaveCount(2);
    await page.screenshot({ path: join(SHOTS, `${w}-day-storage.png`) });
    await page.locator('.backup-list').getByRole('button').first().click();
    await page.screenshot({ path: join(SHOTS, `${w}-day-restore-dialog.png`) });
    await app.close();
  });
}

test('storage page in spanish at the largest text size', async () => {
  const { app, page } = await launch(freshDir());
  await resize(app, 1280, 800);
  await page.getByRole('button', { name: 'settings' }).click();
  await page.getByRole('radiogroup', { name: 'text size' }).getByText('16').click();
  await page.getByRole('radiogroup', { name: 'interface language' }).getByText('español').click();
  await page.getByRole('button', { name: 'almacenamiento y copias' }).click();
  await expect(page.getByRole('heading', { name: 'almacenamiento y copias' })).toBeVisible();
  await page.screenshot({ path: join(SHOTS, '1280-night-storage-es-16px.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await app.close();
});

test('a second instance on the same data folder exits and focuses the first', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  const second = execFileSync(
    process.execPath,
    [
      '-e',
      `const { spawnSync } = require('node:child_process');
       const r = spawnSync(require('electron'), [process.argv[1], '--user-data-dir=' + process.argv[2]], { timeout: 20000 });
       process.stdout.write(String(r.status));`,
      MAIN,
      dir,
    ],
    { cwd: join(__dirname, '..') },
  ).toString();
  expect(second).toBe('0');
  expect(await api(page, (o) => o.app.recoveryStatus())).toEqual({ state: 'ok' });
  await app.close();
});

test('unsubscribing from window events gives the page nothing back', async () => {
  const { app, page } = await launch(freshDir());
  expect(await page.evaluate('typeof window.orquel.window.onMaximizedChange(() => {})()')).toBe(
    'undefined',
  );
  await expect(page.evaluate('window.orquel.window.onMaximizedChange(42)')).rejects.toThrow();
  await app.close();
});
