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
          // A key the server no longer accepts (expired or revoked).
          if (body.includes('reject me')) return res.writeHead(401).end();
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
    // All 18 providers are offered (13 with a key or local, plus five CLIs on the user plan), and the list keeps its own scroll.
    const rows = page.locator('.provider-rows > li');
    await expect(rows).toHaveCount(18);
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

test('spend: a server without a stated price, a monthly cap and the account link', async () => {
  test.skip(!server, `port ${PORT} is taken`);
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'connect openai-compatible' }).click();
    const dialog = page.getByRole('dialog', { name: 'connect an openai-compatible server' });
    await dialog.getByLabel('server address').fill(`http://127.0.0.1:${PORT}/v1`);
    await dialog.getByRole('button', { name: 'test and continue' }).click();
    const done = page.getByRole('dialog', { name: 'openai-compatible connected' });
    await done.getByLabel('account name').fill('my server');
    await done.getByRole('button', { name: 'start' }).click();
    await expect(done).toBeHidden();
    await expect(page.getByRole('contentinfo')).toContainText('openai-compatible');
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'model' });
    // Nobody states this server's price: the palette says "unknown", never a number.
    await expect(palette.locator('.palette-head')).toContainText('$ / 1M in · out');
    const row = palette.getByRole('option', { name: /local-chat-7b/ });
    await expect(row).toContainText('unknown');
    await expect(row).toHaveAccessibleName(
      /list price, usd per 1M tokens, input \/ output: unknown/,
    );
    // With nothing to compare, the line under the list says why instead of staying blank.
    await expect(palette.locator('.palette-fact')).toHaveText(
      'local-chat-7b: nobody states its list price, so it is not compared',
    );
    expect(await rowsDoNotOverlap(page, '.palette-row')).toEqual([]);
    await page.screenshot({ path: join(SHOTS, '1280-night-palette-prices.png') });
    await row.dblclick();
    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('2+2?');
    await box.press('Enter');
    await expect(page.getByRole('log', { name: 'messages' })).toContainText('2 + 2 = 4');
    // The status bar shows this month's real spend, and opens usage.
    const spend = page.getByRole('contentinfo').getByRole('button', { name: '$0.00 this month' });
    await expect(spend).toBeVisible();

    await spend.click();
    await expect(page.getByRole('heading', { name: 'spend by account' })).toBeVisible();
    const card = page.locator('.spend-card').filter({ hasText: 'my server' });
    await expect(card).toContainText('no cap');
    // Nobody states this server's price: the request is counted, its cost is not invented.
    const requests = card.locator('.spend-item').filter({ hasText: 'requests this month' });
    await expect(requests).toContainText('1');
    await expect(requests).toContainText('1 without a stated price, not counted');
    await expect(page.locator('.spend-totals')).toContainText('$0.00');
    await expect(page.locator('.spend-totals')).toContainText('8');
    await expect(card.locator('meter')).toHaveCount(0);

    await card.getByRole('button', { name: 'set cap' }).click();
    const cap = page.getByRole('dialog', { name: 'monthly spend cap' });
    const amount = cap.getByLabel('cap per month (usd)');
    await expect(amount).toBeFocused();
    await amount.fill('12.345');
    await expect(cap.getByText('write an amount in dollars')).toBeVisible();
    await expect(cap.getByRole('button', { name: 'save' })).toBeDisabled();
    await amount.fill('12,50');
    await cap.getByLabel('warn at').fill('75');
    await axe(page);
    // Both boxes share top, bottom and height; nothing in the dialog spills past its padding.
    const boxes = await cap.locator('.cap-input').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.top), Math.round(r.bottom)];
      }),
    );
    expect(boxes[0]).toEqual(boxes[1]);
    const inside = await cap.evaluate((d) => {
      const box = d.getBoundingClientRect();
      return [...d.querySelectorAll('*')].every((el) => {
        const r = el.getBoundingClientRect();
        return r.width === 0 || (r.left >= box.left && r.right <= box.right + 0.5);
      });
    });
    expect(inside).toBe(true);
    await page.screenshot({ path: join(SHOTS, '1280-night-cap-dialog.png') });
    await cap.getByRole('button', { name: 'save' }).click();
    await expect(cap).toBeHidden();
    await expect(card).toContainText('$0.00 / $12.50');
    // Spent and cap read as one line.
    const amountBox = await card.locator('.spend-amount').boundingBox();
    expect(amountBox?.height).toBeLessThan(30);
    await expect(card).toContainText('on pace');
    await expect(card.getByRole('meter')).toHaveAccessibleName('$0.00 spent of a $12.50 cap');
    // Esc closes it without saving.
    await card.getByRole('button', { name: 'change cap' }).click();
    await page.keyboard.press('Escape');
    await expect(cap).toBeHidden();
    await axe(page);

    for (const theme of ['night', 'day'] as const) {
      await page.evaluate(`window.orquel.settings.set({ theme: '${theme}' })`);
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      for (const width of [960, 1280, 1920]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
        expect(await rowsDoNotOverlap(page, '.spend-row, .spend-item')).toEqual([]);
        // Every value of every card ends on the card's content edge, and labels share one start.
        const edges = await page.evaluate(() =>
          [...document.querySelectorAll('.spend-card')].map((c) => {
            const items = [...c.querySelectorAll('.spend-item:not(.spend-item-wide)')];
            return {
              dt: [
                ...new Set(
                  items.map((i) =>
                    Math.round(i.querySelector('dt')?.getBoundingClientRect().left ?? -1),
                  ),
                ),
              ],
              dd: [
                ...new Set(
                  items.map((i) =>
                    Math.round(i.querySelector('dd')?.getBoundingClientRect().right ?? -1),
                  ),
                ),
              ],
            };
          }),
        );
        for (const e of edges) {
          expect(e.dt).toHaveLength(1);
          expect(e.dd).toHaveLength(1);
        }
        // The totals and the cards are separate boxes with a gap, not glued together.
        const gap = await page.evaluate(() => {
          const a = document.querySelector('.spend-totals')?.getBoundingClientRect();
          const b = document.querySelector('.spend-cards')?.getBoundingClientRect();
          return a && b ? b.top - a.bottom : -1;
        });
        expect(gap).toBeGreaterThanOrEqual(12);
        // The card never spills out of its column.
        const spill = await page.evaluate(() =>
          [...document.querySelectorAll('.spend-card *')].some((el) => {
            const card = el.closest('.spend-card')?.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            return !!card && r.width > 0 && r.right > card.right + 0.5;
          }),
        );
        expect(spill).toBe(false);
        await page.screenshot({ path: join(SHOTS, `${width}-${theme}-spend.png`) });
      }
    }
    await page.evaluate("window.orquel.settings.set({ theme: 'night' })");
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'night'));
    // Spanish is longer: at the narrowest width nothing spills or overlaps either.
    await page.getByRole('button', { name: 'settings', exact: true }).click();
    await page.getByRole('radiogroup', { name: 'interface language' }).getByText('español').click();
    await page.getByRole('button', { name: 'uso y gasto' }).click();
    await expect(page.getByRole('heading', { name: 'gasto por cuenta' })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(960, 600);
    });
    await page.waitForTimeout(150);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    expect(await rowsDoNotOverlap(page, '.spend-row, .spend-item, .spend-policy .setting')).toEqual(
      [],
    );
    await page.locator('.spend-policy').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, '960-night-es-spend-policy.png') });
    await page.getByRole('button', { name: 'ajustes', exact: true }).click();
    await page
      .getByRole('radiogroup', { name: 'idioma de la interfaz' })
      .getByText('english')
      .click();
    await page.getByRole('button', { name: 'usage and spend' }).click();
    await expect(page.getByRole('heading', { name: 'spend by account' })).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
    });

    // "account settings" opens this very account in settings › providers, with its cap.
    await card.getByRole('button', { name: 'account settings' }).click();
    await expect(page.getByRole('heading', { name: /my server/ })).toBeVisible();
    await expect(page.getByText('$12.50 / month')).toBeVisible();
    await expect(page.getByText('warns at 75 %')).toBeVisible();

    // The price comparison is a setting on the usage page, saved with the others.
    await page.getByRole('button', { name: 'usage and spend' }).click();
    await page
      .getByRole('radiogroup', { name: 'price comparison in the model picker' })
      .getByText('no', { exact: true })
      .click();
    expect(await page.evaluate('window.orquel.settings.get().then((s) => s.priceHints)')).toBe(
      false,
    );

    // A key the provider rejects: one notice in the workspace, with the way out.
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await box.fill('reject me');
    await box.press('Enter');
    const notice = page.locator('.key-notice');
    await expect(notice).toContainText(
      'openai-compatible · my server: the provider rejected the key',
    );
    await axe(page);
    // Message on the left, actions on the right, all on one centred line.
    const [text, actions] = await Promise.all([
      notice.locator('.notice-title').boundingBox(),
      notice.locator('.key-notice-actions').boundingBox(),
    ]);
    expect(
      Math.abs(
        (text?.y ?? 0) + (text?.height ?? 0) / 2 - (actions?.y ?? 0) - (actions?.height ?? 0) / 2,
      ),
    ).toBeLessThan(2);
    await page.screenshot({ path: join(SHOTS, '1280-night-key-notice.png') });

    // A task on that key fails too: the notice counts it, and an in-app notice (the window has
    // the focus) opens the tasks section; it never retries or decides anything itself.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
    await page.evaluate(`window.orquel.accounts.list().then((list) =>
      window.orquel.tasks.create({
        title: 'rejected task',
        prompt: 'reject me again',
        accountId: list.find((a) => a.alias === 'my server').id,
        model: 'local-chat-7b',
        effort: null,
      }))`);
    await expect(notice).toContainText('1 task failed on this key');
    const toast = page.getByRole('region', { name: 'notices' }).locator('.toast');
    await expect(toast).toContainText('a task failed');
    await expect(toast).toContainText('rejected task');
    // Inside the window, clear of the status bar, with a close target of at least 24 px.
    const [t, close, bar] = await Promise.all([
      toast.boundingBox(),
      toast.getByRole('button', { name: 'dismiss notice' }).boundingBox(),
      page.locator('.statusbar').boundingBox(),
    ]);
    expect((t?.x ?? 0) + (t?.width ?? 0)).toBeLessThanOrEqual(1280);
    expect((t?.y ?? 0) + (t?.height ?? 0)).toBeLessThan(bar?.y ?? 0);
    expect(Math.min(close?.width ?? 0, close?.height ?? 0)).toBeGreaterThanOrEqual(24);
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-toast.png') });
    await toast.getByRole('button', { name: 'open tasks' }).click();
    await expect(toast).toHaveCount(0);
    await expect(page.locator('.main')).toHaveAttribute('aria-label', 'tasks');

    // A Windows notification button starts Orquel again with its link: the running app opens
    // the place; anything else only brings the window forward.
    const link = (url: string) =>
      app.evaluate(({ app: electronApp }, arg) => {
        electronApp.emit('second-instance', {}, ['orquel.exe', arg], '');
      }, url);
    await link('orquel://open/approvals');
    await expect(page.locator('.main')).toHaveAttribute('aria-label', 'approvals');
    await link('orquel://open/settings?x=1');
    await link('orquel://open/../usage');
    await page.waitForTimeout(200);
    await expect(page.locator('.main')).toHaveAttribute('aria-label', 'approvals');
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await notice.getByRole('button', { name: 'paste new key' }).click();
    await expect(page.getByRole('heading', { name: /my server/ })).toBeVisible();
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
