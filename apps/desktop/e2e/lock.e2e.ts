import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Windows Hello can't be driven by a test: ORQUEL_TEST_HELLO (unpackaged builds only) gives its answer.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');

async function launch(userData: string, hello: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_TEST_HELLO: hello, ORQUEL_OLLAMA_URL: 'http://127.0.0.1:9' },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor({ state: 'attached' });
  return { app, page };
}
const axe = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .setLegacyMode(true)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);

test('starts locked, hides everything behind, and unlocks only when Windows Hello verifies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ lock: true, lockMinutes: 15 }));
  let { app, page } = await launch(dir, 'Canceled');
  try {
    const lock = page.locator('.app-lock');
    await expect(lock.getByRole('heading', { name: 'orquel is locked' })).toBeVisible();
    const unlock = lock.getByRole('button', { name: 'unlock · face, fingerprint or pin' });
    await expect(unlock).toBeFocused();
    await expect(lock).toContainText('no tasks running');
    await expect(lock).toContainText('locks after 15 min without use');
    // Behind the lock: nothing paints, shortcuts don't fire, settings don't change.
    await expect(page.locator('.shell')).toHaveCSS('visibility', 'hidden');
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Control+,');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.evaluate('window.orquel.settings.set({ lock: false })')).rejects.toThrow();
    // Main refuses what would act or draw over the lock (a save dialog, the browser view); the
    // page may still read its lists, and hide the browser.
    await expect(page.evaluate('window.orquel.usage.exportCsv()')).rejects.toThrow(/locked/);
    await expect(
      page.evaluate(
        'window.orquel.browser.show({ tab: 1, rect: { x: 0, y: 0, width: 100, height: 100 } })',
      ),
    ).rejects.toThrow(/locked/);
    await page.evaluate('window.orquel.browser.show(null)');
    await page.evaluate('window.orquel.tasks.list()');
    // The taskbar and Alt+Tab show only "orquel", whatever the page sets as its title.
    await page.evaluate(() => (document.title = 'a private conversation'));
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle()))
      .toBe('orquel');
    await axe(page);

    for (const theme of ['night', 'day'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      for (const width of [960, 1280]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        // One centred column: the button and the title share the window's centre line.
        const [title, button] = await Promise.all([
          lock.getByRole('heading').boundingBox(),
          unlock.boundingBox(),
        ]);
        const centre = (b: typeof title) => (b ? b.x + b.width / 2 : 0);
        expect(Math.abs(centre(title) - width / 2)).toBeLessThan(2);
        expect(Math.abs(centre(button) - width / 2)).toBeLessThan(2);
        await page.screenshot({ path: join(SHOTS, `lock-${width}-${theme}.png`) });
      }
    }

    // Cancelled: it says so on its fixed line and stays locked.
    await unlock.click();
    await expect(lock).toContainText('cancelled. try again when you are ready.');
    await expect(lock).toBeVisible();
    await app.close();

    ({ app, page } = await launch(dir, 'Verified'));
    await page
      .locator('.app-lock')
      .getByRole('button', { name: /unlock/ })
      .click();
    await expect(page.locator('.app-lock')).toHaveCount(0);
    await expect(page.locator('.shell')).toHaveCSS('visibility', 'visible');

    // Settings › privacy: off at once; on again only through Windows Hello; lock now.
    await page
      .locator('.rail')
      .getByRole('button', { name: /settings/ })
      .click();
    await page.getByRole('navigation', { name: 'settings sections' }).getByText('privacy').click();
    const toggle = page.getByRole('switch', { name: 'lock with windows hello' });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByRole('button', { name: 'lock now' })).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'privacy-1280-night.png') });
    // A dialog open at lock time closes: the top layer would paint it over the lock screen.
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // So does an in-app notice: its task title must not show over the lock.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.send('app:notice', {
        kind: 'done',
        title: 'task done',
        body: 'private title · m',
        place: 'tasks',
        action: 'open tasks',
      }),
    );
    await expect(page.getByText('private title · m')).toBeVisible();
    await page.getByRole('button', { name: 'lock now' }).focus();
    await page.evaluate(() => {
      const d = document.createElement('dialog');
      d.textContent = 'secret';
      document.querySelector('.shell')?.append(d);
      d.showModal();
    });
    await page.evaluate('window.orquel.lock.lockNow()');
    await expect(page.locator('.app-lock')).toBeVisible();
    await expect(page.getByText('secret')).toBeHidden();
    await expect(page.getByText('private title · m')).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
