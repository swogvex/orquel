import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signLicence } from '../src/main/licence';

// Keys signed here with a throwaway pair; ORQUEL_TEST_LICENCE_KEY (unpackaged builds only) makes
// the app trust its public half instead of the owner's.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const today = new Date().toISOString().slice(0, 10);
const inAYear = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);

async function launch(userData: string, extra: string[] = []) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US', ...extra],
    env: {
      ...process.env,
      ORQUEL_TEST_LICENCE_KEY: PUBLIC,
      ORQUEL_OLLAMA_URL: 'http://127.0.0.1:9',
    },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor({ state: 'attached' });
  await page
    .locator('.rail')
    .getByRole('button', { name: /settings|ajustes/ })
    .click();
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

test('settings › about: version, a licence checked offline, and every answer in place', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  let { app, page } = await launch(dir);
  try {
    const nav = page.getByRole('navigation', { name: 'settings sections' });
    await nav.getByText('about').click();
    const about = page.locator('.settings-column');
    await expect(about.getByRole('heading', { name: 'about' })).toBeVisible();
    await expect(about).toContainText(/\d+\.\d+\.\d+\S* · beta/);
    await expect(about).toContainText('no licence on this pc');

    const field = page.getByRole('textbox', { name: 'licence key' });
    const activate = page.getByRole('button', { name: 'activate on this pc' });
    const status = page.getByRole('status');
    // From the field to the button: the answer line is reserved, so this never changes.
    const buttonTop = async () =>
      ((await activate.boundingBox())?.y ?? 0) - ((await field.boundingBox())?.y ?? 0);
    const before = await buttonTop();

    await activate.click();
    await expect(status).toHaveText('paste a key first.');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toBeFocused();
    // The answer has its own line: the button never moves when it appears.
    expect(await buttonTop()).toBe(before);

    const gift = signLicence(
      { id: '0123456789abcdef', kind: 'gift', issued: today, expires: inAYear },
      privateKey,
    );
    // One character changed: the signature no longer matches.
    const body = gift.split('-');
    body[3] = body[3] === 'AAAA' ? 'BBBB' : 'AAAA';
    await field.fill(body.join('-'));
    await field.press('Enter');
    await expect(status).toHaveText(
      'this key is not valid. copy it again, whole: it starts with ORQL.',
    );
    await page.screenshot({ path: join(SHOTS, 'about-invalid-1280-night.png') });
    // Typing clears the warning; the field shows the whole key, nothing masked.
    await field.fill('ORQL-');
    await expect(field).not.toHaveAttribute('aria-invalid');
    await expect(status).toHaveText('');

    const ended = signLicence(
      { id: 'fedcba9876543210', kind: 'personal', issued: '2026-01-02', expires: '2026-01-31' },
      privateKey,
    );
    await field.fill(ended);
    await activate.click();
    await expect(status).toHaveText('this key has ended. ask for a new one.');
    await expect(about).toContainText('no licence on this pc');

    await field.fill(` ${gift.toLowerCase()} `);
    await expect(field).toHaveValue(` ${gift.toLowerCase()} `);
    await activate.click();
    await expect(status).toHaveText('activated: gift licence');
    await expect(field).toHaveValue('');
    await expect(about).toContainText('active · gift licence');
    const masked = `ORQL-${gift.slice(5, 9)}-…-${gift.replace(/-/g, '').slice(-4)}`;
    await expect(about).toContainText(masked);
    await expect(about).toContainText(/works until/);
    // Many at once (a page in a loop): every one succeeds; none trips over another's write.
    const results = (await page.evaluate(
      `Promise.all(Array.from({ length: 30 }, () => window.orquel.about.activate(${JSON.stringify(gift)})))`,
    )) as { ok: boolean }[];
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await buttonTop()).toBe(before);
    await axe(page);

    for (const theme of ['night', 'day'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      for (const width of [960, 1280]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        // One column, one right edge: values, field and divider lines end together; no sideways scroll.
        const edges = await page.evaluate(() => {
          const right = (el: Element | null) => Math.round(el?.getBoundingClientRect().right ?? 0);
          const left = (el: Element | null) => Math.round(el?.getBoundingClientRect().left ?? 0);
          const pane = document.querySelector('.settings-page') as Element;
          return {
            rows: [...document.querySelectorAll('.settings-column .setting')].map(right),
            field: right(document.querySelector('.licence-key')),
            fieldLeft: left(document.querySelector('.licence-key')),
            buttonLeft: left(document.querySelector('.licence-actions button')),
            titleLeft: left(document.querySelector('.settings-column .page-title')),
            overflow: pane.scrollWidth - pane.clientWidth,
          };
        });
        expect(new Set([...edges.rows, edges.field]).size).toBe(1);
        expect(new Set([edges.fieldLeft, edges.buttonLeft, edges.titleLeft]).size).toBe(1);
        expect(edges.overflow).toBe(0);
        await page.screenshot({ path: join(SHOTS, `about-${width}-${theme}.png`) });
      }
    }
    await app.close();

    // Kept across a restart; an edited file is not a licence.
    ({ app, page } = await launch(dir));
    await page.getByRole('navigation', { name: 'settings sections' }).getByText('about').click();
    await expect(page.locator('.settings-column')).toContainText('active · gift licence');
    await app.close();
    const saved = JSON.parse(readFileSync(join(dir, 'licence.json'), 'utf8')) as { key: string };
    writeFileSync(
      join(dir, 'licence.json'),
      JSON.stringify({
        key: saved.key.slice(0, 10) + (saved.key[10] === 'A' ? 'B' : 'A') + saved.key.slice(11),
      }),
    );
    // Spanish this time, at the narrowest window: the longest copy still fits.
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ language: 'es' }));
    ({ app, page } = await launch(dir));
    await page
      .getByRole('navigation', { name: 'secciones de ajustes' })
      .getByText('acerca de')
      .click();
    await expect(page.locator('.settings-column')).toContainText('sin licencia en este pc');
    await expect(page.evaluate('window.orquel.about.activate("x".repeat(5000))')).rejects.toThrow();

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(960, 600),
    );
    await page.waitForTimeout(150);
    expect(
      await page.evaluate(() => {
        const pane = document.querySelector('.settings-page') as Element;
        return pane.scrollWidth - pane.clientWidth;
      }),
    ).toBe(0);
    await page.screenshot({ path: join(SHOTS, 'about-960-es.png') });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('settings › about at 150 % scaling up to 1920, by keyboard only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  // Windows display scaling at 150 %.
  const { app, page } = await launch(dir, ['--force-device-scale-factor=1.5']);
  try {
    // From the settings sections to an active licence without the mouse.
    const nav = page.getByRole('navigation', { name: 'settings sections' });
    await nav.getByRole('button', { name: 'appearance' }).focus();
    for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowDown');
    await expect(nav.getByRole('button', { name: 'about' })).toBeFocused();
    await page.keyboard.press('Enter');
    const field = page.getByRole('textbox', { name: 'licence key' });
    await page.keyboard.press('Tab');
    await expect(field).toBeFocused();
    const key = signLicence(
      { id: '00000000000000aa', kind: 'personal', issued: today, expires: null },
      privateKey,
    );
    await page.keyboard.insertText(key);
    // The button is off while the field is empty: Tab only reaches it once it is on.
    await expect(page.getByRole('button', { name: 'activate on this pc' })).toBeEnabled();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'activate on this pc' })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByRole('status')).toHaveText('activated: personal licence');
    await expect(page.locator('.settings-column')).toContainText('never ends');

    for (const theme of ['night', 'day'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      for (const width of [960, 1280, 1920]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        expect(await page.evaluate('devicePixelRatio')).toBeGreaterThanOrEqual(1.5);
        // Nothing wider than its pane, and every row's text stays inside the column.
        const spill = await page.evaluate(() => {
          const pane = document.querySelector('.settings-page') as Element;
          const column = document.querySelector('.settings-column') as Element;
          const edge = column.getBoundingClientRect().right;
          let worst = pane.scrollWidth - pane.clientWidth;
          for (const el of column.querySelectorAll('*'))
            worst = Math.max(worst, el.getBoundingClientRect().right - edge);
          return worst;
        });
        expect(spill).toBeLessThanOrEqual(0.5);
        await page.screenshot({ path: join(SHOTS, `about-${width}-${theme}-150.png`) });
      }
    }
    await axe(page);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
