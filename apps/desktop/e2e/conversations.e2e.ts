import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Stored conversations end to end, against a fake Ollama that echoes the last message
// ("slow" never finishes, so a running answer can be followed across conversations).

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11498;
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
          return json({
            capabilities: ['completion'],
            model_info: { 'qwen3.context_length': 40960 },
          });
        if (req.url === '/api/chat') {
          const last = (JSON.parse(body) as { messages: { content: string }[] }).messages.at(-1);
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const line = (v: unknown) => res.write(JSON.stringify(v) + '\n');
          line({ message: { role: 'assistant', content: 'echo: ' }, done: false });
          if (last?.content === 'slow') return;
          // "long" answers with many lines, so the reader can scroll.
          if (last?.content === 'long')
            line({
              message: {
                role: 'assistant',
                content: Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n'),
              },
              done: false,
            });
          line({ message: { role: 'assistant', content: last?.content ?? '' }, done: false });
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

async function launch(userData: string, size = { width: 1280, height: 800 }, extra: string[] = []) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US', ...extra],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  await app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.unmaximize();
    win?.setContentSize(s.width, s.height);
  }, size);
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

const list = (page: Page) => page.getByRole('complementary', { name: 'conversations' });
const row = (page: Page, name: string | RegExp) =>
  list(page).getByRole('button', { name, exact: typeof name === 'string' });

async function say(page: Page, text: string) {
  const box = page.getByRole('combobox', { name: 'message' });
  await box.fill(text);
  // The last answer's text can show before its stream has closed; Enter sends only once "send" is back.
  await expect(page.getByRole('button', { name: 'send', exact: true })).toBeEnabled();
  await box.press('Enter');
}

test('conversations are saved, searched, renamed, pinned, archived, trashed and restored', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  let { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    // Ctrl K only works once the new account has loaded (slow machines: wait for it).
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    // No conversation yet: no empty list column.
    await expect(list(page)).toHaveCount(0);
    // An empty new conversation shows no title and no "new" button, only the model chip.
    await expect(page.locator('.chat-title')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'new', exact: true })).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();

    await page.screenshot({ path: join(SHOTS, 'conversations-empty-1280.png') });
    const log = page.getByRole('log', { name: 'messages' });
    await say(page, 'vectors for five million embeddings');
    await expect(log).toContainText('echo: vectors for five million embeddings');
    await expect(row(page, 'vectors for five million embeddings')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'vectors for five million embeddings',
    );
    await expect(
      page.getByRole('tab', { name: 'vectors for five million embeddings', selected: true }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'new', exact: true }).click();
    await expect(log).not.toContainText('vectors');
    await say(page, 'ramen recipe');
    await expect(log).toContainText('echo: ramen recipe');
    await say(page, 'with miso');
    await expect(log).toContainText('echo: with miso');

    // Switching keeps each conversation's own messages and draft.
    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('half-written');
    await row(page, 'vectors for five million embeddings').click();
    await expect(log).toContainText('echo: vectors');
    await expect(log).not.toContainText('ramen');
    await expect(box).toHaveValue('');
    await row(page, 'ramen recipe').click();
    await expect(box).toHaveValue('half-written');
    await box.fill('');

    // Search reaches the answers too, with the matching passage.
    const search = page.getByRole('searchbox', { name: 'search conversations' });
    await page.keyboard.press('Control+Shift+F');
    await expect(search).toBeFocused();
    await page.keyboard.type('miso');
    await expect(list(page).locator('.conv-item')).toHaveCount(1);
    await expect(list(page).locator('.conv-snippet')).toContainText('[miso]');
    await axe(page);
    await page.keyboard.press('Escape');
    await expect(list(page).locator('.conv-item')).toHaveCount(2);

    // Rename with F2; the header and title bar follow.
    await row(page, 'ramen recipe').focus();
    await page.keyboard.press('F2');
    await page.keyboard.type('ramen at home');
    await page.keyboard.press('Enter');
    await expect(row(page, 'ramen at home')).toBeFocused();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('ramen at home');

    // The actions menu: keyboard (shift f10) and pointer (⋯).
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'pin' })).toBeFocused();
    await axe(page);
    await page.keyboard.press('Enter');
    await expect(list(page).getByRole('heading', { name: 'pinned' })).toBeVisible();
    await page.keyboard.press('Escape');

    // The time and the ⋯ button share one slot, centred on the row; nothing moves on hover.
    const first = list(page).locator('.conv-row').first();
    const rowBox = await first.boundingBox();
    const title = await first.locator('.conv-title').boundingBox();
    await first.hover();
    const more = await first.locator('.conv-more').boundingBox();
    const mid = (b: { y: number; height: number } | null) => (b ? b.y + b.height / 2 : NaN);
    expect(Math.abs(mid(more) - mid(rowBox))).toBeLessThanOrEqual(1);
    expect((more?.x ?? 0) + (more?.width ?? 0)).toBeLessThanOrEqual(
      (rowBox?.x ?? 0) + (rowBox?.width ?? 0),
    );
    expect(await first.locator('.conv-title').boundingBox()).toEqual(title);
    await page.mouse.move(5, 300);

    await page.screenshot({ path: join(SHOTS, 'conversations-1280.png') });

    // Archive, then the archived view and back.
    await list(page)
      .getByRole('button', { name: 'actions for vectors for five million embeddings' })
      .click();
    await page.getByRole('menuitem', { name: 'archive' }).click();
    await list(page).getByRole('button', { name: 'archived · 1' }).click();
    await expect(row(page, 'vectors for five million embeddings')).toBeVisible();
    await list(page)
      .getByRole('button', { name: /conversations/ })
      .first()
      .click();

    // Trash the open one: the panel starts a new conversation; restore it; delete it for good.
    await row(page, 'ramen at home').click();
    await row(page, 'ramen at home').press('Delete');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('new conversation');
    await list(page).getByRole('button', { name: 'trash · 1' }).click();
    await expect(list(page).getByText('deleted for good 30 days')).toBeVisible();
    await list(page).getByRole('button', { name: 'actions for ramen at home' }).click();
    await page.getByRole('menuitem', { name: 'restore' }).click();
    await expect(list(page).getByText('the trash is empty.')).toBeVisible();
    await list(page).locator('.conv-back').click();
    await row(page, 'ramen at home').press('Delete');
    await list(page).getByRole('button', { name: 'trash · 1' }).click();
    await list(page).getByRole('button', { name: 'actions for ramen at home' }).click();
    await page.getByRole('menuitem', { name: 'delete for good' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'delete for good' }).click();
    await expect(list(page).getByText('the trash is empty.')).toBeVisible();
    await list(page).locator('.conv-back').click();

    // An answer keeps streaming while another conversation is open, and shows when you return.
    await list(page).getByRole('button', { name: 'archived · 1' }).click();
    await list(page)
      .getByRole('button', { name: 'actions for vectors for five million embeddings' })
      .click();
    // Slow to move back, so the view on screen has changed by the time the list reloads.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => Promise<unknown>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const update = handlers.get('conversations:update');
      if (!update) throw new Error('no handler');
      handlers.set('conversations:update', async (...args) => {
        await new Promise((r) => setTimeout(r, 600));
        return update(...args);
      });
    });
    await page.getByRole('menuitem', { name: 'move back' }).click();
    await list(page).locator('.conv-back').click();
    await row(page, 'vectors for five million embeddings').click();
    await say(page, 'slow');
    await expect(log.getByText('answering…')).toBeVisible();
    await page.getByRole('button', { name: 'new', exact: true }).click();
    await expect(list(page).locator('.conv-meta .dot-streaming')).toHaveCount(1);
    await row(page, 'vectors for five million embeddings').click();
    await expect(log.getByText('answering…')).toBeVisible();
    await expect(log).toContainText('echo:');
    await page.getByRole('button', { name: 'stop' }).click();
    await expect(log.getByText('stopped')).toBeVisible();

    // A restart opens the same conversation with everything in it.
    await app.close();
    ({ app, page } = await launch(dir));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'vectors for five million embeddings',
    );
    await expect(page.getByRole('log', { name: 'messages' })).toContainText('stopped');
    await expect(row(page, 'vectors for five million embeddings')).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Layout at every size and theme: the list's search band and the chat header share one
    // bottom line, and nothing overflows sideways.
    for (const theme of ['night', 'day'] as const) {
      await page.evaluate(`window.orquel.settings.set({ theme: '${theme}' })`);
      await page.reload();
      await page.locator('.conv-item').first().waitFor();
      for (const width of [960, 1280, 1920]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        const band = await list(page).locator('.conv-search').boundingBox();
        const head = await page.locator('.chat-head').boundingBox();
        expect(
          Math.abs((band?.y ?? 0) + (band?.height ?? 0) - (head?.y ?? 0) - (head?.height ?? 0)),
        ).toBeLessThanOrEqual(0.5);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
        // Header title, first message and composer start on the same lane.
        const lefts = await Promise.all(
          ['.chat-title', '.turn-text', '.composer-input'].map(
            async (sel) => (await page.locator(sel).first().boundingBox())?.x ?? NaN,
          ),
        );
        expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1);
        await page.screenshot({ path: join(SHOTS, `${width}-${theme}-conversations-list.png`) });
      }
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tabs, up to four panels, dividers, focus mode and the layout coming back', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  let { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    const panels = page.locator('.panel:not([hidden])');

    await say(page, 'alpha');
    await expect(tab('alpha')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+t');
    await expect(page.getByRole('tab', { name: 'new conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await say(page, 'beta');
    await expect(tab('beta')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Tab');
    await expect(tab('alpha')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('log', { name: 'messages' }).first()).toContainText('echo: alpha');

    // Ctrl \ opens the hidden tab beside; the focused panel is marked.
    await page.keyboard.press('Control+Backslash');
    await expect(panels).toHaveCount(2);
    await expect(page.locator('.panel[data-focused]')).toContainText('echo: beta');
    // The divider moves with the arrow keys and stops at 20 %.
    const divider = page.getByRole('separator', { name: 'panel width' });
    await divider.focus();
    await page.keyboard.press('ArrowRight');
    await expect(divider).toHaveAttribute('aria-valuenow', '55');
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', '20');
    await divider.dblclick();
    await expect(divider).toHaveAttribute('aria-valuenow', '50');

    // Four panels make a 2 x 2 grid; side by side panels share their header line.
    await page.getByRole('button', { name: 'split' }).click();
    await page.getByRole('button', { name: 'split' }).click();
    await expect(panels).toHaveCount(4);
    await expect(page.getByRole('button', { name: 'split' })).toBeDisabled();
    const heads = await page.locator('.panel:not([hidden]) .chat-head').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, bottom: r.bottom, width: r.width };
      }),
    );
    expect(Math.abs((heads[0]?.bottom ?? 0) - (heads[1]?.bottom ?? 1))).toBeLessThanOrEqual(0.5);
    expect(Math.abs((heads[2]?.bottom ?? 0) - (heads[3]?.bottom ?? 1))).toBeLessThanOrEqual(0.5);
    expect(Math.abs((heads[0]?.x ?? 0) - (heads[2]?.x ?? 1))).toBeLessThanOrEqual(0.5);
    expect(Math.abs((heads[0]?.width ?? 0) - (heads[1]?.width ?? 1))).toBeLessThanOrEqual(1.5);
    expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    await axe(page);
    for (const theme of ['night', 'day'] as const) {
      await page.evaluate(`window.orquel.settings.set({ theme: '${theme}' })`);
      await page.reload();
      await expect(panels).toHaveCount(4);
      for (const width of [960, 1280, 1920]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
        // Narrow panels fold the list away; nothing is cut off at the top of a panel.
        await expect(page.getByRole('complementary', { name: 'conversations' })).toHaveCount(
          width === 960 ? 0 : 1,
        );
        const tops = await page.locator('.panel:not([hidden])').evaluateAll((els) =>
          els.map((el) => {
            // Welcome text of an empty panel: it must start inside the panel.
            const log = el.querySelector('.chat-log');
            const first = log?.querySelector('.chat-empty');
            return first && log
              ? first.getBoundingClientRect().top - log.getBoundingClientRect().top
              : 0;
          }),
        );
        expect(Math.min(...tops)).toBeGreaterThanOrEqual(0);
        // Tabs keep their full width when there is room for them.
        if (width === 1920)
          expect((await page.getByRole('tab').first().boundingBox())?.width).toBeGreaterThan(200);
        // The selected tab is fully in view.
        const strip = await page.locator('.tab-strip').boundingBox();
        const selected = await page.getByRole('tab', { selected: true }).boundingBox();
        expect((selected?.x ?? 0) + (selected?.width ?? 0)).toBeLessThanOrEqual(
          (strip?.x ?? 0) + (strip?.width ?? 0) + 0.5,
        );
        await page.screenshot({ path: join(SHOTS, `${width}-${theme}-panels-4.png`) });
      }
    }
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
    });

    // Closing a panel keeps its tab; Ctrl W closes the focused tab.
    await page.getByRole('button', { name: 'close panel 4' }).click();
    await expect(panels).toHaveCount(3);
    await expect(page.getByRole('tab')).toHaveCount(4);

    // Focus mode hides the rail and the list.
    await page.keyboard.press('Control+.');
    await expect(page.getByRole('navigation', { name: 'sections' })).toBeHidden();
    await expect(page.getByRole('complementary', { name: 'conversations' })).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, '1280-night-focus-mode.png') });
    await page.keyboard.press('Control+.');
    await expect(page.getByRole('navigation', { name: 'sections' })).toBeVisible();

    // An answer keeps going in its panel while another panel is used.
    await page.locator('.panel[data-focused] .composer-input').fill('slow');
    await page.locator('.panel[data-focused] .composer-input').press('Enter');
    await expect(page.locator('.panel[data-focused]')).toContainText('answering…');
    await page.locator('.panel:not([hidden])').first().click();
    await expect(page.locator('.panel:not([hidden])').nth(2)).toContainText('answering…');

    // The layout comes back after a restart.
    await app.close();
    ({ app, page } = await launch(dir));
    await expect(page.locator('.panel:not([hidden])')).toHaveCount(3);
    await expect(page.getByRole('tab')).toHaveCount(4);
    await expect(page.getByRole('tab', { name: 'alpha', exact: true })).toBeVisible();
    await page.keyboard.press('Control+w');
    await expect(page.getByRole('tab')).toHaveCount(3);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a conversation in its own window, settings in step, back as a tab; layouts saved and used', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  let { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await say(page, 'gamma');
    await expect(page.getByRole('log', { name: 'messages' })).toContainText('echo: gamma');

    // ↗ moves it to a window of its own; the tab closes.
    const opened = app.waitForEvent('window');
    await page.getByRole('button', { name: 'open in its own window' }).click();
    const own = await opened;
    await own.locator('.shell-detached').waitFor();
    await expect(own.getByRole('log', { name: 'messages' })).toContainText('echo: gamma');
    await expect(own.locator('.crumbs')).toContainText('gamma');
    await expect(page.getByRole('tab', { name: 'gamma', exact: true })).toHaveCount(0);
    await own.screenshot({ path: join(SHOTS, 'detached-window.png') });
    // It keeps working on its own: send and get the answer there.
    await own.getByRole('combobox', { name: 'message' }).fill('delta');
    await own.getByRole('combobox', { name: 'message' }).press('Enter');
    await expect(own.getByRole('log', { name: 'messages' })).toContainText('echo: delta');
    // A theme change in the main window reaches it.
    await page.getByRole('button', { name: 'settings' }).click();
    await page.getByRole('radiogroup', { name: 'theme' }).getByText('day').click();
    await expect(own.locator('html')).toHaveAttribute('data-theme', 'day');
    await page.getByRole('button', { name: 'conversations' }).click();

    // Restart: the window comes back.
    await app.close();
    ({ app, page } = await launch(dir));
    await expect.poll(() => app.windows().length).toBe(2);
    const back = app.windows().find((w) => w !== page);
    if (!back) throw new Error('detached window missing');
    await back.locator('.shell-detached').waitFor();
    await expect(back.getByRole('log', { name: 'messages' })).toContainText('echo: delta');
    // "back to main window" closes it and opens the conversation as a tab.
    await back.getByRole('button', { name: 'back to main window' }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await expect(page.getByRole('tab', { name: 'gamma', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Layouts: save two panels with their model, then use it.
    await page.keyboard.press('Control+Backslash');
    await page.getByRole('button', { name: 'layouts' }).click();
    await page.getByRole('menuitem', { name: 'save this layout…' }).click();
    const nameBox = page.getByRole('dialog', { name: 'save this layout' });
    await expect(nameBox.getByLabel('name')).toBeFocused();
    await axe(page);
    await page.keyboard.type('pair');
    await page.keyboard.press('Enter');
    await expect(nameBox).toBeHidden();
    const tabsBefore = await page.getByRole('tab').count();
    await page.getByRole('button', { name: 'layouts' }).click();
    await expect(page.getByRole('menuitem', { name: /pair/ }).first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab')).toHaveCount(tabsBefore + 2);
    await expect(page.locator('.panel:not([hidden])')).toHaveCount(2);
    await expect(page.locator('.panel:not([hidden]) .chip').first()).toContainText('qwen3:14b');
    // Delete it.
    await page.getByRole('button', { name: 'layouts' }).click();
    await page.getByRole('menuitem', { name: 'delete «pair»' }).click();
    await page.getByRole('button', { name: 'layouts' }).click();
    await expect(page.getByRole('menuitem', { name: /pair/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the reading position and unsent drafts come back after a tab switch and a restart', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  let { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await say(page, 'long');
    const log = page.getByRole('log', { name: 'messages' });
    await expect(log).toContainText('line 300');
    // Read from the middle and leave a draft.
    await log.evaluate((el) => {
      el.scrollTop = 1200;
      el.dispatchEvent(new Event('scroll'));
    });
    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('unsent words');
    await page.waitForTimeout(800); // past the save delays (500 ms draft, 300 ms position)

    // Another tab on this panel and back: same place, same draft.
    await page.keyboard.press('Control+t');
    await expect(box).toHaveValue('');
    await page.keyboard.press('Control+Shift+Tab');
    await expect(box).toHaveValue('unsent words');
    expect(await log.evaluate((el) => el.scrollTop)).toBe(1200);

    // Restart: both come back.
    await app.close();
    ({ app, page } = await launch(dir));
    const again = page.getByRole('log', { name: 'messages' });
    await expect(again).toContainText('line 300');
    await expect(page.getByRole('combobox', { name: 'message' })).toHaveValue('unsent words');
    await expect.poll(() => again.evaluate((el) => el.scrollTop)).toBe(1200);

    // Sending clears the draft for good; reading to the end forgets the position.
    await page.getByRole('combobox', { name: 'message' }).press('Enter');
    await expect(again).toContainText('echo: unsent words');
    await page.waitForTimeout(800);
    await app.close();
    ({ app, page } = await launch(dir));
    const last = page.getByRole('log', { name: 'messages' });
    await expect(last).toContainText('echo: unsent words');
    await expect(page.getByRole('combobox', { name: 'message' })).toHaveValue('');
    await expect
      .poll(() => last.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(40);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('editing a message makes a new version; ‹ › moves between them; export writes the file', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    const log = page.getByRole('log', { name: 'messages' });
    await say(page, 'one');
    await expect(log).toContainText('echo: one');
    await say(page, 'two');
    await expect(log).toContainText('echo: two');

    // Edit the first message: a new version; the old branch is kept.
    const first = log.locator('.turn-user').first();
    await first.hover();
    await first.getByRole('button', { name: 'edit your message' }).click();
    const box = first.getByRole('textbox', { name: 'edit your message' });
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('one');
    await axe(page);
    await box.fill('ONE');
    await box.press('Enter');
    await expect(log).toContainText('echo: ONE');
    await expect(log).not.toContainText('two');
    await expect(first.locator('.branch-nav')).toHaveText('‹2/2›');
    await page.screenshot({ path: join(SHOTS, '1280-night-versions.png') });
    await first.getByRole('button', { name: 'previous version' }).click();
    await expect(log).toContainText('echo: two');
    await expect(first.locator('.branch-nav')).toHaveText('‹1/2›');
    await first.getByRole('button', { name: 'next version' }).click();
    await expect(log).toContainText('echo: ONE');

    // Export: the save dialog is answered with a temp path; the file holds the branch on screen.
    for (const [name, ext] of [
      ['export as markdown', 'md'],
      ['export as html page', 'html'],
      ['export as json (every version)', 'json'],
    ] as const) {
      const file = join(dir, `out.${ext}`);
      await app.evaluate(({ dialog }, path) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as never;
      }, file);
      await page
        .getByRole('complementary', { name: 'conversations' })
        .getByRole('button', { name: /^actions for/ })
        .first()
        .click();
      await page.getByRole('menuitem', { name }).click();
      // The file exists before writeFile fills it: wait for content, not existence.
      await expect.poll(() => existsSync(file) && readFileSync(file, 'utf8')).toBeTruthy();
      const text = readFileSync(file, 'utf8');
      if (ext === 'md') {
        expect(text).toContain('**you**\n\nONE');
        expect(text).not.toContain('two');
      } else if (ext === 'html') {
        expect(text).toContain('echo: ONE');
        expect(text).not.toMatch(/<script/i);
      } else expect(text).toContain('"content": "two"'); // every version
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compare: the same question to two models, blind mode, and keeping one answer', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    const pick = async (name: RegExp) => {
      await page.keyboard.press('Control+k');
      await page.getByRole('dialog', { name: 'model' }).getByRole('option', { name }).dblclick();
    };
    await pick(/qwen3:14b/);
    await say(page, 'base');
    await expect(page.getByRole('log', { name: 'messages' })).toContainText('echo: base');

    // Opens as a tab, with the conversation's model; a second model is needed.
    await page.getByRole('button', { name: 'compare', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'compare', selected: true })).toBeVisible();
    const panel = page.locator('.panel:not([hidden]) .compare');
    const question = panel.getByRole('textbox', { name: 'question for every model' });
    await expect(question).toHaveAttribute('placeholder', 'add at least two models (ctrl k)');
    await pick(/llama3\.2:1b/);
    await expect(panel.locator('.compare-col')).toHaveCount(2);

    await question.fill('which one?');
    await question.press('Enter');
    const cols = panel.locator('.compare-col');
    await expect(cols.nth(0)).toContainText('echo: which one?');
    await expect(cols.nth(1)).toContainText('echo: which one?');
    await expect(cols.nth(0)).toContainText('free · local');
    await expect(cols.nth(1).locator('.compare-state')).toHaveText('done');
    // Footers (and their buttons) on one line.
    const feet = await panel
      .locator('.compare-col-foot')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
    expect(Math.abs((feet[0] ?? 0) - (feet[1] ?? 1))).toBeLessThanOrEqual(0.5);
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-compare.png') });
    // Nothing saved yet.
    await expect(page.getByRole('complementary', { name: 'conversations' })).toContainText('base');

    // Blind mode: names hidden.
    await panel.getByRole('button', { name: 'blind' }).click();
    await question.fill('again?');
    await question.press('Enter');
    await expect(cols.nth(0).locator('.compare-col-head')).toContainText(/model [AB]/);
    await expect(cols.nth(0).locator('.compare-metrics')).not.toContainText('local');
    await expect(cols.nth(0).locator('.compare-metrics')).not.toContainText('tokens');
    await expect(cols.nth(1).locator('.compare-state')).toHaveText('done');
    await page.screenshot({ path: join(SHOTS, '1280-night-compare-blind.png') });

    // Keep one: the tab becomes the conversation it came from, with that answer added.
    await cols.nth(1).getByRole('button', { name: 'keep this answer' }).click();
    const log = page.getByRole('log', { name: 'messages' });
    await expect(log).toContainText('echo: base');
    await expect(log).toContainText('echo: again?');
    await expect(page.getByRole('tab', { name: 'base' }).first()).toBeVisible();

    // Usage › personal arena: the blind round just kept counts for both models.
    await page.getByRole('button', { name: 'usage and spend' }).click();
    const arena = page.getByRole('table', { name: 'personal arena' });
    await expect(arena.getByRole('row')).toHaveCount(3);
    await expect(page.locator('.fact').first()).toContainText('1');
    // Rate column, cell by cell: the kept model first.
    await expect(arena.locator('tbody td:last-child')).toHaveText(['100 %', '0 %']);
    // Every bar starts and ends at the same x, whatever the number beside it.
    const bars = await arena
      .locator('.rate-bar')
      .evaluateAll((els) =>
        els.map((el) => [el.getBoundingClientRect().left, el.getBoundingClientRect().right]),
      );
    expect(bars[0]).toEqual(bars[1]);
    await axe(page);
    // The filter and the title share a centre line; nothing overflows at any size.
    for (const theme of ['night', 'day'] as const) {
      await page.evaluate(`window.orquel.settings.set({ theme: '${theme}' })`);
      await page.reload();
      await expect(arena.getByRole('row')).toHaveCount(3);
      for (const width of [960, 1280, 1920]) {
        await app.evaluate(({ BrowserWindow }, w) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
        }, width);
        await page.waitForTimeout(150);
        const mid = async (sel: string) => {
          const b = await page.locator(sel).first().boundingBox();
          return b ? b.y + b.height / 2 : NaN;
        };
        expect(
          Math.abs(
            (await mid('.segmented-small')) -
              (await mid('.page-grid .section-head .section-title')),
          ),
        ).toBeLessThanOrEqual(3);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
        // Main and side section titles share one line when side by side.
        const titles = await page
          .locator('.page-grid .section-head .section-title')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
        if (width >= 1280)
          expect(Math.abs((titles[0] ?? 0) - (titles[1] ?? 1))).toBeLessThanOrEqual(0.5);
        await page.screenshot({ path: join(SHOTS, `${width}-${theme}-usage.png`) });
      }
    }
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
    });
    await page.getByRole('radio', { name: 'all choices' }).check();
    await page.getByRole('button', { name: 'clear arena history' }).click();
    const dialog = page.getByRole('dialog', { name: 'clear the personal arena?' });
    await expect(dialog).toContainText('1 choice is deleted for good');
    await dialog.getByRole('button', { name: 'clear arena history' }).click();
    await expect(page.getByText('no choices yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'clear arena history' })).toBeDisabled();
    await page.screenshot({ path: join(SHOTS, '1280-day-usage-empty.png') });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('import a ChatGPT and a Claude export: preview, import, open, and nothing twice', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const { app, page } = await launch(dir);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    const fixtures = join(__dirname, '../../../packages/core/test-fixtures/imports');
    const files = [
      join(fixtures, 'chatgpt-conversations.json'),
      join(fixtures, 'claude-conversations.json'),
    ];
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as never;
    }, files);

    await page.getByRole('button', { name: 'settings' }).click();
    await page
      .getByRole('navigation', { name: 'settings sections' })
      .getByRole('button', { name: 'storage and backups' })
      .click();
    const section = page.getByRole('region', { name: 'import conversations' });
    await section.getByRole('button', { name: 'choose export files…' }).click();
    const box = section.locator('.import-preview');
    await expect(box).toContainText('chatgpt export + claude export');
    await expect(box).toContainText('4 conversations · 14 messages');
    await expect(box).toContainText('from');
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-import-preview.png') });
    await box.getByRole('button', { name: 'import 4 conversations' }).click();
    await expect(section.getByRole('status')).toHaveText('4 conversations imported');

    // Again: nothing new.
    await section.getByRole('button', { name: 'choose export files…' }).click();
    await expect(box).toContainText('nothing new');
    await expect(box).toContainText('4 conversations are already here');
    await box.getByRole('button', { name: 'close' }).click();
    await section.getByRole('button', { name: 'choose export files…' }).click();
    await box.getByRole('button', { name: 'close' }).click();

    // Not an export: a clear message, nothing changes.
    await app.evaluate(
      ({ dialog }, path) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as never;
      },
      join(fixtures, 'README.md'),
    );
    await section.getByRole('button', { name: 'choose export files…' }).click();
    await expect(section.getByRole('status')).toContainText('not a chatgpt or claude export');

    // The imported conversations are there, with their versions.
    await page.getByRole('button', { name: 'conversations' }).click();
    const list = page.getByRole('complementary', { name: 'conversations' });
    await expect(list.locator('.conv-item')).toHaveCount(4);
    await list.getByRole('button', { name: 'Índice HNSW o IVF-PQ', exact: true }).click();
    const log = page.getByRole('log', { name: 'messages' });
    await expect(log).toContainText('Entonces HNSW, sin duda.');
    await expect(log.locator('.branch-nav')).toHaveText('‹2/2›');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace screens at 150 % text: nothing overflows sideways', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  // Windows display scaling at 150 %.
  const { app, page } = await launch(dir, undefined, ['--force-device-scale-factor=1.5']);
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await say(page, 'a question long enough to wrap onto more than one line at a large text size');
    await expect(page.getByRole('log', { name: 'messages' })).toContainText('echo:');
    const fits = () => page.evaluate('document.documentElement.scrollWidth <= innerWidth');
    for (const width of [960, 1280]) {
      await app.evaluate(({ BrowserWindow }, w) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(w, Math.round((w * 10) / 16));
      }, width);
      await page.waitForTimeout(150);
      expect(await page.evaluate('devicePixelRatio')).toBeGreaterThanOrEqual(1.5);
      expect(await fits()).toBe(true);
      await page.screenshot({ path: join(SHOTS, `${width}-night-chat-150.png`) });
      await page.keyboard.press('Control+Backslash');
      expect(await fits()).toBe(true);
      // Everything painted in a panel stays inside it (a long title once pushed the chat's
      // contents under the next panel while the boxes themselves measured fine).
      const spill = await page.locator('.panel:not([hidden])').evaluateAll((panels) =>
        panels.map((p) => {
          const edge = p.getBoundingClientRect().right;
          let worst = 0;
          for (const el of p.querySelectorAll('*'))
            worst = Math.max(worst, el.getBoundingClientRect().right - edge);
          return worst;
        }),
      );
      expect(Math.max(...spill)).toBeLessThanOrEqual(0.5);
      // Every header keeps one line: same height in each panel, buttons never stacked.
      const heads = await page
        .locator('.panel:not([hidden]) .chat-head')
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(Math.max(...heads) - Math.min(...heads)).toBeLessThanOrEqual(0.5);
      expect(Math.max(...heads)).toBeLessThanOrEqual(58);
      await page.screenshot({ path: join(SHOTS, `${width}-night-panels-150.png`) });
      await page.getByRole('button', { name: 'close panel 2' }).click();
      await page.getByRole('button', { name: 'compare', exact: true }).click();
      expect(await fits()).toBe(true);
      await page.screenshot({ path: join(SHOTS, `${width}-night-compare-150.png`) });
      await page.keyboard.press('Control+w');
      await page.getByRole('button', { name: 'usage and spend' }).click();
      expect(await fits()).toBe(true);
      await page.screenshot({ path: join(SHOTS, `${width}-night-usage-150.png`) });
      await page.getByRole('button', { name: 'conversations' }).click();
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
