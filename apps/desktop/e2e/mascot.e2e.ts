import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Obi end to end, against a fake Ollama ("slow" never finishes): the hero and welcome Obi, the
// composer state (ready → done → failed → writing) in a slot that never moves the key hints, and
// both Obis looking at the box while the person types.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11497;
let ollama: Server | undefined;

const startOllama = () =>
  new Promise<Server>((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const json = (v: unknown) =>
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        if (req.url === '/api/tags') return json({ models: [{ name: 'qwen3:14b' }] });
        if (req.url === '/api/show')
          return json({
            capabilities: ['completion'],
            model_info: { 'qwen3.context_length': 40960 },
          });
        if (req.url === '/api/chat') {
          const last = (JSON.parse(body) as { messages: { content: string }[] }).messages.at(-1);
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const line = (v: unknown) => res.write(JSON.stringify(v) + '\n');
          if (last?.content === 'fail') {
            line({ error: 'boom' });
            return res.end();
          }
          line({ message: { role: 'assistant', content: 'echo: ' }, done: false });
          if (last?.content === 'slow') return;
          line({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' });
          return res.end();
        }
        res.writeHead(404).end();
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });

test.beforeAll(async () => {
  ollama = await startOllama().catch(() => undefined);
});
test.afterAll(() => {
  ollama?.closeAllConnections();
  ollama?.close();
});

const axe = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .setLegacyMode(true)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
/** Switches the theme the way a user does, then comes back to conversations. */
async function theme(page: Page, name: 'night' | 'day') {
  await page.getByRole('button', { name: 'settings', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'settings sections' })
    .getByRole('button', { name: 'appearance' })
    .click();
  await page.getByRole('radiogroup', { name: 'theme' }).getByText(name, { exact: true }).click();
  await expect(page.locator(':root')).toHaveAttribute('data-theme', name);
  await page.getByRole('button', { name: 'conversations', exact: true }).click();
}

test('obi: welcome, composer states and listening', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${dir}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.unmaximize();
    win?.setContentSize(1280, 800);
  });
  await page.evaluate('window.orquel.app.recoveryStatus()');
  const state = page.locator('.composer-obi-text [data-on]');
  try {
    // No providers: the hero already says what is missing; the status bar has no Obi either.
    await expect(page.locator('.obi')).toHaveCount(0);

    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await expect(page.locator('.chat-empty .obi')).toBeVisible();
    await expect(state).toHaveText('ready');
    // Decorative: the text beside it says the state, so screen readers skip the drawing.
    await expect(page.locator('.composer-obi .obi')).toHaveAttribute('aria-hidden', 'true');
    // The state slot keeps one width, so the key hints never move when the state changes.
    const slot = page.locator('.composer-obi-text');
    const slotWidth = async () => (await slot.boundingBox())?.width;
    const width = await slotWidth();
    await axe(page);

    // Listening: typing turns both Obis' eyes to the box; an empty box does not.
    const eyes = page.locator('.chat-empty .obi-eyes');
    const box = page.getByRole('combobox', { name: 'message' });
    await box.focus();
    await expect(eyes).toHaveCSS('transform', 'none');
    await box.fill('hello');
    await expect(eyes).not.toHaveCSS('transform', 'none');
    await expect(page.locator('.composer-obi .obi-eyes')).not.toHaveCSS('transform', 'none');
    for (const t of ['night', 'day'] as const) {
      await theme(page, t);
      await box.focus();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS, `1280-${t}-obi-listening.png`) });
    }
    await theme(page, 'night');

    // An answer that ends: done for a moment, then ready again.
    await box.press('Enter');
    await expect(state).toHaveText('done');
    await page.waitForTimeout(400); // colour transition
    await page.screenshot({ path: join(SHOTS, '1280-night-obi-done.png') });
    await page
      .locator('.composer')
      .screenshot({ path: join(SHOTS, '1280-night-obi-done-composer.png') });
    expect(await slotWidth()).toBe(width);
    await expect(state).toHaveText('ready', { timeout: 5000 });

    // A failed answer: red, until the next message.
    await box.fill('fail');
    await box.press('Enter');
    await expect(state).toHaveText('something failed');
    expect(await slotWidth()).toBe(width);
    await page.waitForTimeout(400); // colour transition
    await page.screenshot({ path: join(SHOTS, '1280-night-obi-error.png') });
    await page
      .locator('.composer')
      .screenshot({ path: join(SHOTS, '1280-night-obi-error-composer.png') });

    // An answer that keeps coming: writing.
    await box.fill('slow');
    await box.press('Enter');
    await expect(state).toHaveText('writing the answer');
    await page.waitForTimeout(400); // colour transition
    await page.screenshot({ path: join(SHOTS, '1280-night-obi-writing.png') });
    await page
      .locator('.composer')
      .screenshot({ path: join(SHOTS, '1280-night-obi-writing-composer.png') });
    await theme(page, 'day');
    await page.waitForTimeout(400); // colour transition
    await page.screenshot({ path: join(SHOTS, '1280-day-obi-writing.png') });
    await page
      .locator('.composer')
      .screenshot({ path: join(SHOTS, '1280-day-obi-writing-composer.png') });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(960, 640),
    );
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(SHOTS, '960-day-obi-writing.png') });
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);

    // Reduced motion: no animation runs, the state still reads.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(
      await page.evaluate(
        () => document.querySelector('.composer-obi .obi-cursor')?.getAnimations().length,
      ),
    ).toBe(0);
    await expect(state).toHaveText('writing the answer');
    // Stopping is not "done".
    await page.getByRole('button', { name: 'stop' }).click();
    await expect(state).toHaveText('ready');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
