import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signLicence } from '../src/main/licence';
import type { OrquelApi } from '../src/shared/ipc';
import { startOllama, stopOllama, type Sent } from './agent-helpers';

// After launch: 14 days with everything, then free mode (one chat with any model; the rest needs a
// key). ORQUEL_TEST_TRIAL turns it on in unpackaged builds and keeps the trial's mark in a file
// instead of the registry.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11497;
const DAY = 86_400_000;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const seen: Sent[] = [];
let ollama: Server | undefined;

test.beforeAll(async () => {
  ollama = await startOllama(PORT, (sent) => {
    seen.push(sent);
    return { text: 'answer from the model' };
  });
});
test.afterAll(() => stopOllama(ollama));

const temp = () => mkdtempSync(join(tmpdir(), 'orquel-free-'));
async function launch(userData: string, mark: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
    env: {
      ...process.env,
      ORQUEL_TEST_TRIAL: mark,
      ORQUEL_TEST_LICENCE_KEY: PUBLIC,
      ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}`,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.locator('.shell').waitFor();
  // First run: storage starts once the new database key is safe on disk (~10 s).
  await page.evaluate('window.orquel.app.recoveryStatus()');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800),
  );
  return { app, page };
}
/** Runs in the page: 'ok', or the last word of the error main answered with. */
const api = (page: Page, fn: (o: OrquelApi) => Promise<unknown>) =>
  page.evaluate(
    `(${fn.toString()})(window.orquel).then(() => 'ok', (e) => e.message.split(' ').pop())`,
  );
const axe = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .setLegacyMode(true)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
const rail = (page: Page, name: RegExp) => page.locator('.rail').getByRole('button', { name });
async function about(page: Page) {
  await rail(page, /settings|ajustes/).click();
  await page
    .getByRole('navigation')
    .getByRole('button', { name: /^(about|acerca de)$/ })
    .click();
  return page.locator('.settings-column');
}
const SKILL = '---\nname: short-answers\ndescription: Answers in one line.\n---\nSECRET-SKILL-TEXT';
const send = async (page: Page, text: string) => {
  const box = page.getByRole('combobox', { name: 'message' }).first();
  await box.fill(text);
  const before = seen.length;
  await box.press('Enter');
  await expect.poll(() => seen.length).toBeGreaterThan(before);
  await expect(page.getByText('answer from the model').last()).toBeVisible();
};

test('trial, free mode and the way back with a key', async () => {
  test.setTimeout(180_000);
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = temp();
  const mark = join(temp(), 'mark');

  // ── the trial: everything works
  {
    const { app, page } = await launch(dir, mark);
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await expect(await about(page)).toContainText('free trial · 14 days left');
    await page.screenshot({ path: join(SHOTS, 'free-about-trial-1280.png') });
    expect(
      await page.evaluate(
        `window.orquel.skills.create({ body: ${JSON.stringify(SKILL)}, scope: 'global', target: '' }).then(() => 'ok', (e) => e.message)`,
      ),
    ).toBe('ok');
    await rail(page, /conversations/).click();
    await page.getByRole('button', { name: 'browser in this chat' }).click();
    await send(page, 'in the trial');
    expect(seen.at(-1)?.tools).toContain('open_page');
    expect(JSON.stringify(seen.at(-1)?.messages)).toContain('SECRET-SKILL-TEXT');
    await page.keyboard.press('Control+\\');
    await expect(page.locator('.panel:not([hidden])')).toHaveCount(2);
    await app.close();
  }

  // ── 20 days later: one chat, and nothing lost
  const [started, last] = readFileSync(mark, 'utf8').split(' ').map(Number);
  writeFileSync(mark, `${(started ?? 0) - 20 * DAY} ${last}`);
  {
    const { app, page } = await launch(dir, mark);
    await expect(page.locator('.panel:not([hidden])')).toHaveCount(1);
    const dialog = page.getByRole('dialog', { name: 'this needs a licence' });
    await expect(dialog).toBeHidden(); // never on its own
    await page.getByText('in the trial').first().click();
    const toggle = page.getByRole('button', { name: 'browser in this chat' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await send(page, 'in free mode');
    expect(seen.at(-1)?.tools).toEqual([]);
    expect(JSON.stringify(seen.at(-1)?.messages)).not.toContain('SECRET-SKILL-TEXT');

    // Each locked thing says so when it is used, and leaves things as they were.
    const asks = async (act: () => Promise<unknown>) => {
      await act();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'cancel' }).click();
      await expect(dialog).toBeHidden();
    };
    await asks(() => page.keyboard.press('Control+\\'));
    await expect(page.locator('.panel:not([hidden])')).toHaveCount(1);
    await asks(() => toggle.click());
    await asks(() => page.getByRole('button', { name: 'compare', exact: true }).click());
    await asks(() => page.getByRole('button', { name: /own window/ }).click());
    expect(app.windows()).toHaveLength(1);
    await rail(page, /tasks/).click();
    await asks(() => page.getByRole('button', { name: '+ task' }).click());
    await rail(page, /skills/).click();
    await expect(page.getByRole('note')).toContainText('switched off');
    await page.screenshot({ path: join(SHOTS, 'free-skills-1280.png') });
    await axe(page);
    await asks(() => page.getByRole('button', { name: /new skill/ }).click());

    // A page that skips the buttons is refused by the core.
    expect(await api(page, (o) => o.memory.save({ text: 'x' }))).toBe('licence');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'cancel' }).click();
    // Data stays free.
    expect(await api(page, (o) => o.backup.create())).toBe('ok');
    expect(await api(page, (o) => o.skills.list())).toBe('ok');

    // The dialog in both themes and at the smallest window, then about in Spanish.
    await rail(page, /tasks/).click();
    await page.getByRole('button', { name: '+ task' }).click();
    for (const theme of ['night', 'day'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.screenshot({ path: join(SHOTS, `free-dialog-1280-${theme}.png`) });
      await axe(page);
    }
    await dialog.getByRole('button', { name: 'enter a key' }).click();
    await expect(page.locator('.settings-column')).toContainText('free mode');
    await page.screenshot({ path: join(SHOTS, 'free-about-1280-night.png') });
    await axe(page);
    await api(page, (o) => o.settings.set({ language: 'es' }));
    await page.reload();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(960, 640),
    );
    await about(page);
    await expect(page.locator('.settings-column')).toContainText('modo gratis');
    await page.screenshot({ path: join(SHOTS, 'free-about-960-es.png') });
    await rail(page, /skills/).click();
    await page.getByRole('button', { name: 'qué necesita licencia' }).click();
    await page.screenshot({ path: join(SHOTS, 'free-dialog-960-es.png') });
    await page.keyboard.press('Escape');
    await api(page, (o) => o.settings.set({ language: 'en' }));
    await page.reload();

    // A key opens everything at once, and the skill set up in the trial works again.
    const key = signLicence(
      { id: '0123456789abcdef', kind: 'personal', issued: '2026-12-01', expires: null },
      privateKey,
    );
    await about(page);
    await page.getByRole('textbox', { name: 'licence key' }).fill(key);
    await page.getByRole('button', { name: 'activate on this pc' }).click();
    await expect(page.locator('.settings-column')).toContainText('active · personal licence');
    await rail(page, /conversations/).click();
    await page.keyboard.press('Control+\\');
    await expect(page.locator('.panel:not([hidden])')).toHaveCount(2);
    await expect(dialog).toBeHidden();
    await app.close();
  }

  // ── deleting the data does not start the trial again
  {
    const { app, page } = await launch(temp(), mark);
    await expect(await about(page)).toContainText('free mode', { timeout: 20_000 });
    await app.close();
  }
});
