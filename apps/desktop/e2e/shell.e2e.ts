import AxeBuilder from '@axe-core/playwright';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrquelApi } from '../src/shared/ipc';

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');

async function launch(userData: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  return { app, page };
}

const freshDir = () => mkdtempSync(join(tmpdir(), 'orquel-e2e-'));

test('opens with our own chrome only', async () => {
  const { app, page } = await launch(freshDir());
  expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu())).toBeNull();
  await expect(page.getByRole('banner')).toBeVisible();
  for (const name of ['minimize', 'maximize', 'close'])
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'sections' })).toBeVisible();
  await expect(page.getByText('no providers connected')).toBeVisible();
  await app.close();
});

test('downloads nothing on its own (no spellchecker dictionary)', async () => {
  const dir = freshDir();
  const { app } = await launch(dir);
  expect(await app.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled())).toBe(
    false,
  );
  // The dictionary used to arrive from Google ~3 s after a first start.
  await new Promise((r) => setTimeout(r, 5000));
  expect(existsSync(join(dir, 'Dictionaries'))).toBe(false);
  await app.close();
});

test('maximize toggles to restore and back', async () => {
  const { app, page } = await launch(freshDir());
  await page.getByRole('button', { name: 'maximize', exact: true }).click();
  await expect(page.getByRole('button', { name: 'restore', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'restore', exact: true }).click();
  await expect(page.getByRole('button', { name: 'maximize', exact: true })).toBeVisible();
  await app.close();
});

test('keeps the minimum window size', async () => {
  const { app } = await launch(freshDir());
  const size = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.setSize(600, 400);
    return win?.getSize();
  });
  expect(size).toEqual([960, 640]);
  await app.close();
});

test('rail works with the keyboard', async () => {
  const { app, page } = await launch(freshDir());
  const rail = page.getByRole('navigation', { name: 'sections' });
  await rail.getByRole('button', { name: 'conversations' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(rail.getByRole('button', { name: 'projects' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(rail.getByRole('button', { name: 'settings' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rail.getByRole('button', { name: 'settings' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('heading', { name: 'appearance' })).toBeVisible();
  await app.close();
});

test('settings apply at once and survive a restart', async () => {
  const dir = freshDir();
  let { app, page } = await launch(dir);
  await page.getByRole('button', { name: 'settings' }).click();
  await page.getByRole('radiogroup', { name: 'theme' }).getByText('day').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
  await page.getByRole('radiogroup', { name: 'text size' }).getByText('16').click();
  await page.getByRole('radiogroup', { name: 'interface language' }).getByText('español').click();
  await expect(page.getByRole('heading', { name: 'apariencia' })).toBeVisible();
  // The screen changes before the file is written: closing at once could beat the write. Until
  // the first write the file does not exist yet.
  const saved = join(dir, 'settings.json');
  await expect
    .poll(() =>
      existsSync(saved)
        ? (JSON.parse(readFileSync(saved, 'utf8')) as { language?: string }).language
        : null,
    )
    .toBe('es');
  await app.close();

  ({ app, page } = await launch(dir));
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByRole('heading', { name: 'apariencia' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '16' })).toBeChecked();
  await app.close();
});

test('main rejects invalid settings from the page', async () => {
  const { app, page } = await launch(freshDir());
  const result = await page.evaluate(() =>
    (window as unknown as { orquel: OrquelApi }).orquel.settings
      .set({ theme: 'pink' } as never)
      .then(
        () => 'accepted',
        () => 'rejected',
      ),
  );
  expect(result).toBe('rejected');
  expect(await page.evaluate(() => typeof (window as { require?: unknown }).require)).toBe(
    'undefined',
  );
  await app.close();
});

test('no axe violations (WCAG 2.2 AA) in night and day', async () => {
  const { app, page } = await launch(freshDir());
  // Legacy mode runs inside the page; the default mode opens a new page, which Electron cannot.
  const axe = () =>
    new AxeBuilder({ page })
      .setLegacyMode(true)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
  const check = async () => expect((await axe().analyze()).violations).toEqual([]);
  await check();
  await page.getByRole('button', { name: 'settings' }).click();
  await check();
  await page.getByRole('radiogroup', { name: 'theme' }).getByText('day').click();
  await check();
  await page.getByRole('button', { name: 'conversations' }).click();
  await check();
  await app.close();
});

test('screen reader tree: landmarks, names and states', async () => {
  const { app, page } = await launch(freshDir());
  await page.getByRole('button', { name: 'settings' }).click();
  const tree = await page.locator('body').ariaSnapshot();
  // Written out for the review; the asserts below pin the parts Narrator depends on.
  console.log(tree);
  await expect(page.getByRole('banner')).toBeVisible();
  await expect(page.getByRole('main', { name: 'settings' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'night' })).toBeChecked();
  await expect(page.getByRole('radiogroup', { name: 'theme' })).toHaveAccessibleDescription(
    'night is the base design; day keeps the same grid',
  );
  await app.close();
});

// Visual baseline: screenshots for the design review (not pixel-compared).
test('close button hover in night and day', async () => {
  const { app, page } = await launch(freshDir());
  const close = page.getByRole('button', { name: 'close', exact: true });
  const controls = page.locator('.window-controls');
  await close.hover();
  await controls.screenshot({ path: join(SHOTS, 'close-hover-night.png') });
  await page.getByRole('button', { name: 'settings' }).click();
  await page.getByRole('radiogroup', { name: 'theme' }).getByText('day').click();
  await close.hover();
  await controls.screenshot({ path: join(SHOTS, 'close-hover-day.png') });
  await app.close();
});

for (const [w, h] of [
  [960, 640],
  [1280, 800],
  [1920, 1080],
] as const) {
  test(`screenshots at ${w}x${h}`, async () => {
    const { app, page } = await launch(freshDir());
    await app.evaluate(
      ({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(width, height);
      },
      [w, h] as const,
    );
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `${w}-night-conversations.png`) });
    await page.getByRole('button', { name: 'settings' }).click();
    await page.screenshot({ path: join(SHOTS, `${w}-night-settings.png`) });
    await page.getByRole('radiogroup', { name: 'theme' }).getByText('day').click();
    await page.waitForTimeout(100);
    await page.screenshot({ path: join(SHOTS, `${w}-day-settings.png`) });
    await page.evaluate(() => (document.documentElement.style.fontSize = '150%'));
    await page.waitForTimeout(100);
    await page.screenshot({ path: join(SHOTS, `${w}-day-settings-150.png`) });
    await app.close();
  });
}

test('app:// answers 404 for missing files and path escapes', async () => {
  const { app, page } = await launch(freshDir());
  const statuses = await page.evaluate(() =>
    Promise.all(
      ['app://orquel/nope.js', 'app://orquel/%2e%2e/main/index.js', 'app://orquel/index.html'].map(
        (url) =>
          fetch(url).then(
            (r) => r.status,
            () => 'failed',
          ),
      ),
    ),
  );
  expect(statuses).toEqual([404, 404, 200]);
  await app.close();
});

test('windows high contrast keeps current section and chosen option visible', async () => {
  const { app, page } = await launch(freshDir());
  await page.emulateMedia({ forcedColors: 'active' });
  await page.getByRole('button', { name: 'settings' }).click();
  const bg = (selector: string, pseudo?: string) =>
    page.evaluate(
      ([s, p]) => getComputedStyle(document.querySelector(s) as Element, p).backgroundColor,
      [selector, pseudo ?? null] as const,
    );
  const canvas = await bg('body');
  expect(await bg(".rail-button[aria-current='page']", '::before')).not.toBe(canvas);
  expect(await bg(".list-item[aria-current='page']", '::before')).not.toBe(canvas);
  expect(await bg('.segment:has(:checked)')).not.toBe(await bg('.segment:not(:has(:checked))'));
  await page.screenshot({ path: join(SHOTS, 'forced-colors-settings.png') });
  await app.close();
});
