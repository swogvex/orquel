import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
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
          line({ message: { role: 'assistant', content: 'echo: ' }, done: false });
          if (last?.content === 'slow') return;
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

async function launch(userData: string, size = { width: 1280, height: 800 }) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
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
    await expect(page.locator('.crumbs')).toContainText('vectors for five million embeddings');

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
