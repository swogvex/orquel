import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every OpenAI-compatible provider (DeepSeek, Mistral, Qwen, Kimi, OpenRouter, LM Studio, custom)
// goes through the same adapter; a fake server shaped like their documented API drives it here.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11498;
const freshDir = () => mkdtempSync(join(tmpdir(), 'orquel-e2e-'));

let server: Server | undefined;
let lastBody: Record<string, unknown> = {};
let lastAuth: string | undefined;
test.beforeAll(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const s = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        lastAuth = req.headers.authorization;
        if (req.url === '/v1/models')
          return res.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              object: 'list',
              data: [
                { id: 'local-chat-7b', object: 'model' },
                { id: 'nomic-embed-text', object: 'model' },
              ],
            }),
          );
        if (req.url === '/v1/chat/completions') {
          lastBody = JSON.parse(body) as Record<string, unknown>;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
            res.write(
              `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'local-chat-7b', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
            );
          chunk({ reasoning_content: 'sumando…' });
          chunk({ content: '2 + 2 = 4' });
          chunk({}, 'stop');
          res.write(
            `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'local-chat-7b', choices: [], usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } })}\n\n`,
          );
          return res.end('data: [DONE]\n\n');
        }
        res.writeHead(404).end();
      });
    });
    s.once('error', reject);
    s.listen(PORT, '127.0.0.1', () => resolve(s));
  }).catch(() => undefined);
});
test.afterAll(() => {
  server?.closeAllConnections();
  server?.close();
});

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
    // Keep any real Ollama / LM Studio on this PC out of the way.
    env: { ...process.env, ORQUEL_OLLAMA_URL: 'http://127.0.0.1:9' },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  await page.evaluate('window.orquel.app.recoveryStatus()');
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

/** In every row, no child runs over the next one or out of its own box (a long name over its note). */
const rowsDoNotOverlap = (page: Page, rows: string) =>
  page.evaluate((selector) => {
    const bad: string[] = [];
    for (const row of document.querySelectorAll(selector)) {
      const kids = [...row.children] as HTMLElement[];
      kids.forEach((kid, i) => {
        if (kid.scrollWidth > kid.clientWidth + 1 && getComputedStyle(kid).overflow === 'visible')
          bad.push(`${kid.textContent} overflows its box`);
        const next = kids[i + 1];
        if (next && kid.getBoundingClientRect().right > next.getBoundingClientRect().left + 1)
          bad.push(`${kid.textContent} runs over ${next.textContent}`);
      });
    }
    return bad;
  }, rows);

test('a custom OpenAI-compatible server: connect without a key, chat with reasoning', async () => {
  test.skip(!server, `port ${PORT} is taken`);
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    // All 19 providers are offered (13 with a key or local, plus six CLIs on the user plan), and the list keeps its own scroll.
    const rows = page.locator('.provider-rows > li');
    await expect(rows).toHaveCount(19);
    for (const [width, height] of [
      [960, 640],
      [1280, 800],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, size) =>
          BrowserWindow.getAllWindows()[0]?.setContentSize(size.w, size.h),
        { w: width, h: height },
      );
      expect(await rowsDoNotOverlap(page, '.provider-row')).toEqual([]);
    }
    await page.getByRole('button', { name: 'connect openai-compatible' }).click();

    const dialog = page.getByRole('dialog', { name: 'connect an openai-compatible server' });
    await expect(dialog.getByLabel('server address')).toBeFocused();
    const test = dialog.getByRole('button', { name: 'test and continue' });
    // Plain http to another machine is refused before anything is sent.
    await dialog.getByLabel('server address').fill('http://192.168.1.20:8080/v1');
    await expect(test).toBeDisabled();
    await dialog.getByLabel('server address').fill(`http://127.0.0.1:${PORT}/v1`);
    await expect(test).toBeEnabled();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'connect-custom.png') });
    await test.click();

    const done = page.getByRole('dialog', { name: 'openai-compatible connected' });
    await expect(done.getByText('1 model')).toBeVisible();
    await done.getByLabel('account name').fill('my server');
    await done.getByRole('button', { name: 'start' }).click();
    await expect(done).toBeHidden();
    await expect(page.getByRole('contentinfo')).toContainText('openai-compatible');

    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'model' });
    await expect(palette.getByText('openai-compatible · my server')).toBeVisible();
    await palette.getByRole('option', { name: /local-chat-7b/ }).dblclick();

    // The living field is behind the chat; no lane until there are messages.
    const log = page.getByRole('log', { name: 'messages' });
    await expect(page.locator('canvas.chat-field')).toBeVisible();
    await expect(log).not.toHaveClass(/has-turns/);
    await page.screenshot({ path: join(SHOTS, 'chat-field-empty.png') });
    // Moving the pointer over the field keeps the frame rate up (it follows at screen rate).
    const box0 = await log.boundingBox();
    const frames = page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let n = 0;
          const start = performance.now();
          const step = () =>
            ++n < 60 ? requestAnimationFrame(step) : resolve((performance.now() - start) / n);
          requestAnimationFrame(step);
        }),
    );
    for (let i = 0; i < 40 && box0; i++)
      await page.mouse.move(box0.x + 40 + i * 8, box0.y + 60 + (i % 7) * 10);
    const msPerFrame = await frames;
    console.log('field ms per frame while moving:', msPerFrame.toFixed(1));
    expect(msPerFrame).toBeLessThan(20);

    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('2+2?');
    await box.press('Enter');
    await expect(log).toContainText('2 + 2 = 4');
    await expect(log).toHaveClass(/has-turns/);
    await expect(log.getByText('reasoning')).toBeVisible();
    expect(lastBody).toMatchObject({ model: 'local-chat-7b', stream: true });
    // No key was given: nothing secret travels to the server.
    expect(lastAuth).toBe('Bearer none');
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'chat-field-turns.png') });

    // Day theme at the minimum size: the field and the lane adapt.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(960, 640),
    );
    await page.evaluate("window.orquel.settings.set({ theme: 'day' })");
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'day'));
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, 'chat-field-day-960.png') });
    await page.getByRole('button', { name: 'new', exact: true }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, 'chat-field-day-empty-960.png') });
    await page.evaluate("window.orquel.settings.set({ theme: 'night' })");
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'night'));
    await page.getByRole('button', { name: /openai-compatible/ }).click();
    await page.getByRole('button', { name: 'connect provider' }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, 'connect-list-960.png') });
    await page.keyboard.press('Escape');

    // Settings › providers shows where the account talks to.
    await page.keyboard.press('Control+,');
    await page
      .getByRole('navigation', { name: 'settings sections' })
      .getByRole('button', { name: 'providers' })
      .click();
    await expect(page.getByText(`http://127.0.0.1:${PORT}/v1`)).toBeVisible();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('qwen asks for the key region, by keyboard too', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'connect qwen' }).click();
    const dialog = page.getByRole('dialog', { name: 'paste your qwen key' });
    const region = dialog.getByRole('group', { name: 'region of your key' });
    await expect(region.getByRole('radio', { name: /singapore/ })).toBeChecked();
    await region.getByRole('radio', { name: /singapore/ }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(region.getByRole('radio', { name: /united states/ })).toBeChecked();
    await region.getByRole('radio', { name: /workspace/ }).check();
    const url = dialog.getByRole('textbox', { name: 'workspace address' });
    await url.fill('http://not-https.example/v1');
    await dialog.getByLabel('api key').fill('sk-qwen-test-1234567890');
    await expect(dialog.getByRole('button', { name: 'test and continue' })).toBeDisabled();
    await url.fill('https://ws-1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1');
    await expect(dialog.getByRole('button', { name: 'test and continue' })).toBeEnabled();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'connect-qwen.png') });
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
