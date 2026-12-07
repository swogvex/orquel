import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// File tools end to end, against a fake Ollama that reports tool use: a chat works in a project
// folder, the model asks to write a file, the card waits for a yes, and only then is it written.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const WORK = join(__dirname, '../../../test-results/file-tools');
const PORT = 11499;
const CONTENT = 'hola\n'.repeat(40) + 'a very long line '.repeat(20);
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
            capabilities: ['completion', 'tools'],
            model_info: { 'qwen3.context_length': 40960 },
          });
        if (req.url === '/api/chat') {
          const sent = JSON.parse(body) as { tools?: unknown[]; messages: { role: string }[] };
          const answered = sent.messages.some((m) => m.role === 'tool');
          res.writeHead(200, { 'content-type': 'application/x-ndjson' });
          const line = (v: unknown) => res.write(JSON.stringify(v) + '\n');
          if (sent.tools && !answered)
            line({
              message: {
                role: 'assistant',
                content: 'saving your notes',
                tool_calls: [
                  {
                    function: {
                      name: 'write_file',
                      arguments: { path: 'docs/notes-from-the-meeting.md', content: CONTENT },
                    },
                  },
                ],
              },
              done: false,
            });
          else line({ message: { role: 'assistant', content: 'saved' }, done: false });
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
/** Neighbouring cells of one step line never run into each other. */
const stepsOverlap = (page: Page) =>
  page.evaluate(() => {
    const bad: string[] = [];
    for (const row of document.querySelectorAll('.tool-step')) {
      const kids = ([...row.children] as HTMLElement[]).filter((k) => k.tagName === 'SPAN');
      kids.forEach((kid, i) => {
        const a = kid.getBoundingClientRect();
        const b = kids[i + 1]?.getBoundingClientRect();
        if (b && a.top < b.bottom && b.top < a.bottom && a.right > b.left + 1)
          bad.push(`${kid.textContent} runs over ${kids[i + 1]?.textContent}`);
      });
    }
    return bad;
  });

test('file tools: a chat in a project asks before writing, then writes', async () => {
  test.skip(!ollama, `port ${PORT} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  rmSync(WORK, { recursive: true, force: true });
  const folder = join(WORK, 'meeting-site');
  mkdirSync(folder, { recursive: true });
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
  try {
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');

    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
    }, folder);
    await page.getByRole('button', { name: 'projects', exact: true }).click();
    await page.getByRole('button', { name: 'add folder' }).click();
    await expect(page.locator('.project-row')).toHaveCount(1, { timeout: 15_000 });
    await page.getByRole('button', { name: 'conversations', exact: true }).click();

    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    const picker = page.getByRole('combobox', { name: 'project', exact: true });
    await expect(picker).toHaveValue('');
    await picker.selectOption({ label: 'meeting-site' });

    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('write the notes');
    await box.press('Enter');
    const card = page.locator('.approval-card');
    await expect(card).toContainText('write docs/notes-from-the-meeting.md?');
    await expect(page.locator('.composer-obi-text [data-on]')).toHaveText('needs your yes');
    // Nothing is written before the yes; focus stays in the box the person was typing in.
    expect(existsSync(join(folder, 'docs/notes-from-the-meeting.md'))).toBe(false);
    await expect(box).toBeFocused();
    await card.getByText('see the new content').click();
    expect(await stepsOverlap(page)).toEqual([]);
    await axe(page);
    for (const [w, h] of [
      [1280, 800],
      [960, 640],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h),
        [w, h] as const,
      );
      for (const t of ['night', 'day'] as const) {
        await theme(page, t);
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-approval.png`) });
      }
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
      expect(await stepsOverlap(page)).toEqual([]);
    }
    await theme(page, 'night');

    await card.getByRole('button', { name: 'allow once' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator('.tool-step[data-state="done"]')).toHaveCount(1);
    await expect(page.locator('.turn').last()).toContainText('saved');
    expect(readFileSync(join(folder, 'docs/notes-from-the-meeting.md'), 'utf8')).toBe(CONTENT);
    await page.screenshot({ path: join(SHOTS, '960-night-tool-done.png') });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(WORK, { recursive: true, force: true });
  }
});
