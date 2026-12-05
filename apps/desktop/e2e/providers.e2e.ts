import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrquelApi } from '../src/shared/ipc';

// Provider flows without internet: a fake Ollama on its real port answers like the documented API
// (/api/tags, /api/show, streamed /api/chat). Cloud providers are covered by recorded unit tests.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const freshDir = () => mkdtempSync(join(tmpdir(), 'orquel-e2e-'));

/** Not Ollama's real port, so a real Ollama on this PC does not get in the way. */
const OLLAMA_PORT = 11499;
let ollama: Server | undefined;
const startOllama = () =>
  new Promise<Server>((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const json = (v: unknown) =>
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        if (req.url === '/api/tags')
          return json({ models: [{ name: 'qwen3:14b' }, { name: 'llama3.2:1b' }] });
        if (req.url === '/api/show')
          return json(
            (JSON.parse(body) as { model: string }).model === 'qwen3:14b'
              ? {
                  capabilities: ['completion', 'tools', 'thinking'],
                  model_info: { 'qwen3.context_length': 40960 },
                  thinking: { values: ['low', 'medium', 'high'] },
                }
              : { capabilities: ['completion'], model_info: { 'llama.context_length': 131072 } },
          );
        if (req.url === '/api/chat') {
          const last = (JSON.parse(body) as { messages: { content: string }[] }).messages.at(-1);
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const line = (v: unknown) => res.write(JSON.stringify(v) + '\n');
          line({ message: { role: 'assistant', content: 'Hola, ' }, done: false });
          // "slow" never finishes, so the stop button can be tested.
          if (last?.content === 'slow') return;
          line({ message: { role: 'assistant', content: '¿qué tal?' }, done: false });
          line({
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 5,
            eval_count: 3,
          });
          return res.end();
        }
        res.writeHead(404).end();
      });
    });
    server.once('error', reject);
    server.listen(OLLAMA_PORT, '127.0.0.1', () => resolve(server));
  });

test.beforeAll(async () => {
  ollama = await startOllama().catch(() => undefined);
});
test.afterAll(() => {
  ollama?.closeAllConnections();
  ollama?.close();
});

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${OLLAMA_PORT}` },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  await page.evaluate('window.orquel.app.recoveryStatus()');
  return { app, page };
}
const api = <T>(page: Page, fn: (o: OrquelApi) => Promise<T>) =>
  page.evaluate(`(${fn.toString()})(window.orquel)`) as Promise<T>;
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

test('connect local models, choose one with ctrl k, stream an answer and stop one', async () => {
  test.skip(!ollama, `port ${OLLAMA_PORT} is taken`);
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    await expect(page.getByRole('heading', { name: /needs at least one key/ })).toBeVisible();
    await page.getByRole('button', { name: 'use local models' }).click();

    const dialog = page.getByRole('dialog', { name: 'ollama connected' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('2 models')).toBeVisible();
    await expect(dialog.getByLabel('account name')).toHaveValue('local');
    await axe(page);
    await dialog.getByRole('button', { name: 'start' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');

    await expect(page.getByText('choose a model to start')).toBeVisible();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'model' });
    const qwen = palette.getByRole('option', { name: /qwen3:14b/ });
    const llama = palette.getByRole('option', { name: /llama3\.2:1b/ });
    await expect(qwen).toBeVisible();
    await axe(page);
    // Header columns line up with the cells below, to the pixel.
    const centre = async (el: ReturnType<typeof palette.locator>) => {
      const b = await el.boundingBox();
      return b ? Math.round(b.x + b.width / 2) : NaN;
    };
    const headCaps = palette.locator('.palette-head .palette-cap');
    const rowCaps = qwen.locator('.palette-cap');
    for (let c = 0; c < 5; c++)
      expect(
        Math.abs((await centre(headCaps.nth(c))) - (await centre(rowCaps.nth(c)))),
      ).toBeLessThanOrEqual(1);
    // A click selects without closing, and the effort bar never moves between models.
    const effortBar = palette.locator('.palette-effort');
    await llama.click();
    const y = (await effortBar.boundingBox())?.y;
    await expect(effortBar).toContainText('no effort setting');
    await qwen.click();
    await expect(palette).toBeVisible();
    expect((await effortBar.boundingBox())?.y).toBe(y);
    await effortBar.getByText('high').click();
    // Clicking outside closes it; the choice is only taken with use / enter / double click.
    await page.mouse.click(5, 300);
    await expect(palette).toBeHidden();
    await page.keyboard.press('Control+k');
    await expect(palette).toBeVisible();
    await qwen.click();
    await effortBar.getByText('high').click();
    await palette.getByRole('button', { name: 'use' }).click();
    await expect(palette).toBeHidden();
    await expect(page.getByRole('button', { name: /choose model/ })).toContainText('high');
    // Reopening starts clean, whatever was typed before.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('llama');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await expect(palette.getByRole('combobox')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /choose model/ })).toContainText('qwen3:14b');

    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('hola');
    await box.press('Enter');
    const log = page.getByRole('log', { name: 'messages' });
    await expect(log).toContainText('Hola, ¿qué tal?');
    await expect(log.getByText('answering…')).toBeHidden();
    await page.screenshot({ path: join(SHOTS, 'chat-1280.png') });

    const dot = page.getByRole('contentinfo').getByRole('button', { name: /^ollama:/ });
    await expect(dot).toHaveAccessibleName('ollama: ready');
    await box.fill('slow');
    await box.press('Enter');
    await expect(log.getByText('answering…')).toBeVisible();
    await expect(dot).toHaveAccessibleName('ollama: writing the answer');
    // Every dot runs on the document clock, so any number of them breathe in step.
    expect(
      await page
        .locator('.statusbar .dot')
        .evaluateAll((dots) => dots.flatMap((d) => d.getAnimations().map((a) => a.startTime))),
    ).toEqual([0]);
    // The answer keeps running while another section is open.
    await page.getByRole('button', { name: 'settings' }).click();
    await page.getByRole('button', { name: 'conversations' }).click();
    await expect(log.getByText('answering…')).toBeVisible();
    await page.getByRole('button', { name: 'stop' }).click();
    await expect(log.getByText('stopped')).toBeVisible();
    await axe(page);

    // Slash commands: the menu filters as you type; Enter runs the highlighted one.
    await box.fill('/ne');
    await expect(page.getByRole('option', { name: /\/new/ })).toBeVisible();
    await axe(page);
    await box.press('Enter');
    await expect(log).not.toContainText('Hola');
    await expect(box).toHaveValue('');

    // Settings › providers lists the account and its live model capabilities.
    await page.getByRole('button', { name: 'settings' }).click();
    await page
      .getByRole('navigation', { name: 'settings sections' })
      .getByRole('button', { name: 'providers' })
      .click();
    await expect(page.getByRole('heading', { name: 'ollama · local' })).toBeVisible();
    await expect(page.getByRole('row', { name: /qwen3:14b/ })).toContainText('41k');

    // The connect dialog works from the keyboard alone: ↓ picks, Enter goes on, Esc closes.
    await page.getByRole('button', { name: 'connect provider' }).click();
    const connect = page.getByRole('dialog', { name: 'who do you want to connect?' });
    await expect(connect.getByRole('searchbox')).toBeFocused();
    expect(await rowsDoNotOverlap(page, '.choice')).toEqual([]);
    await page.keyboard.press('ArrowDown');
    await expect(connect.getByRole('radio', { name: 'openai gpt' })).toBeChecked();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'paste your openai key' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'providers-1280.png') });

    await page.getByRole('button', { name: 'disconnect' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'disconnect' }).click();
    await expect(page.getByRole('heading', { name: /needs at least one key/ })).toBeVisible();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('keys stay in main, encrypted; bad inputs and unknown links are refused', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    const key = 'sk-test-e2e-1234567890abcdef';
    // No network: connecting saves the key and the account without testing it.
    const account = await api(page, (o) =>
      o.accounts.connect({
        provider: 'openai',
        alias: 'work',
        key: 'sk-test-e2e-1234567890abcdef',
        preferred: true,
        baseUrl: null,
      }),
    );
    expect(account).toMatchObject({ provider: 'openai', alias: 'work', keyHint: 'cdef' });
    expect(JSON.stringify(await api(page, (o) => o.accounts.list()))).not.toContain(key);
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).not.toContain(key);

    const refused = async (fn: (o: OrquelApi) => Promise<unknown>) =>
      expect(
        await page.evaluate(`(${fn.toString()})(window.orquel).then(() => 'ok', () => 'refused')`),
      ).toBe('refused');
    // A local provider takes no key; a cloud one needs one.
    await refused((o) =>
      o.accounts.connect({
        provider: 'ollama',
        alias: 'x',
        key: 'sk-12345678',
        preferred: true,
        baseUrl: null,
      }),
    );
    await refused((o) =>
      o.accounts.connect({
        provider: 'openai',
        alias: 'x',
        key: null,
        preferred: true,
        baseUrl: null,
      }),
    );
    await refused((o) => o.links.open('https://example.com' as never));
    await refused((o) =>
      o.chat.send({
        streamId: 'nope',
        conversationId: 'x',
        accountId: 'x',
        model: 'm',
        modelName: 'm',
        effort: null,
        text: 'hi',
      }),
    );
    await refused((o) => o.conversations.get('not-an-id'));
    await refused((o) =>
      o.conversations.update({ id: '00000000-0000-4000-8000-000000000000', title: '' }),
    );
    await refused((o) => o.conversations.delete('../x'));
    await refused((o) => o.models.list('00000000-0000-4000-8000-000000000000'));

    await api(page, async (o) => {
      const [a] = await o.accounts.list();
      if (a) await o.accounts.disconnect(a.id);
    });
    expect(await api(page, (o) => o.accounts.list())).toEqual([]);
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).not.toContain('account:');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no providers screen at 960 and connect dialog validation', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(960, 640),
    );
    await expect(page.getByRole('heading', { name: /needs at least one key/ })).toBeVisible();
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'no-providers-960.png') });

    await page.getByRole('button', { name: 'connect openai', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'paste your openai key' });
    const next = dialog.getByRole('button', { name: 'test and continue' });
    await dialog.getByLabel('api key').fill('short');
    await expect(next).toBeDisabled();
    await expect(dialog.getByLabel('api key')).toHaveAttribute('type', 'password');
    await dialog.getByRole('button', { name: 'show' }).click();
    await expect(dialog.getByLabel('api key')).toHaveAttribute('type', 'text');
    await axe(page);
    await page.screenshot({ path: join(SHOTS, 'connect-960.png') });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
