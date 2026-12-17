import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createSocket, type Socket } from 'node:dgram';
import type { Server } from 'node:http';
import { createServer, type Server as TcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startOllama, startSite, stopOllama, type Sent } from './agent-helpers';

// Memory and artifacts end to end: keep facts, turn memory on for a project, see them reach the model
// and show with the answer, untick the provider and see them stop; then open an answer's HTML and
// Markdown in tabs of their own, where the HTML's script runs and nothing reaches the network.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const WORK = join(__dirname, '../../../test-results/memory');
const PORT = 11493;
const SITE = 11494;
const ICE = 11495; // TCP for TURN, UDP for STUN
const seen: Sent[] = [];
const hits: string[] = [];
let ollama: Server | undefined;
let site: Server | undefined;
let iceTcp: TcpServer | undefined;
let iceUdp: Socket | undefined;

const HTML = [
  '<!doctype html><title>Counter</title>',
  '<p id="out">waiting</p>',
  `<img src="http://127.0.0.1:${SITE}/img.png">`,
  '<script>',
  "document.getElementById('out').textContent = 'script ran';",
  `fetch('http://127.0.0.1:${SITE}/fetch').catch(() => {});`,
  `new Image().src = 'http://127.0.0.1:${SITE}/beacon';`,
  // WebRTC ignores CSP: ICE would reach any host unless the app's proxy and UDP policy stop it.
  `try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${ICE}' }, { urls: 'turn:127.0.0.1:${ICE}?transport=tcp', username: 'u', credential: 'p' }] });`,
  "pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)); } catch {}",
  `try { top.location = 'http://127.0.0.1:${SITE}/top'; } catch {}`,
  '</script>',
].join('\n');
const ANSWER = [
  'Here is the page:',
  '```html',
  HTML,
  '```',
  'And the notes:',
  '```markdown',
  '# Release notes',
  '',
  'Some **bold** text, `code` and a [link](https://example.com).',
  '',
  '- first',
  '- second',
  '',
  '| name | value |',
  '| --- | --- |',
  '| a | 1 |',
  '```',
].join('\n');

test.beforeAll(async () => {
  ollama = await startOllama(PORT, (sent) => {
    seen.push(sent);
    return { text: ANSWER };
  });
  site = await startSite(SITE, 'reached', hits);
  iceTcp = createServer((c) => {
    hits.push('turn');
    c.destroy();
  }).listen(ICE, '127.0.0.1');
  iceUdp = createSocket('udp4').on('message', () => hits.push('stun'));
  iceUdp.bind(ICE, '127.0.0.1');
});
test.afterAll(() => {
  stopOllama(ollama);
  stopOllama(site);
  iceTcp?.close();
  iceUdp?.close();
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
}
const rowsDoNotOverlap = (page: Page, rows: string) =>
  page.evaluate((selector) => {
    const bad: string[] = [];
    for (const row of document.querySelectorAll(selector)) {
      const kids = [...row.children] as HTMLElement[];
      kids.forEach((kid, i) => {
        const next = kids[i + 1];
        const a = kid.getBoundingClientRect();
        const b = next?.getBoundingClientRect();
        if (b && a.top < b.bottom && b.top < a.bottom && a.right > b.left + 1)
          bad.push(`${kid.textContent} runs over ${next?.textContent}`);
      });
    }
    return bad;
  }, rows);

test('memory and artifacts: facts reach only where allowed, previews run without network', async () => {
  test.skip(!ollama || !site, `port ${PORT} or ${SITE} is taken`);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  rmSync(WORK, { recursive: true, force: true });
  const folder = join(WORK, 'notes-site');
  mkdirSync(folder, { recursive: true });
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${dir}`, '--lang=en-US'],
    env: { ...process.env, ORQUEL_OLLAMA_URL: `http://127.0.0.1:${PORT}` },
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const size = (w: number, h: number) =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows()[0];
        win?.unmaximize();
        win?.setContentSize(w, h);
      },
      [w, h] as const,
    );
  const memoryTab = async () => {
    await page.getByRole('button', { name: 'skills', exact: true }).click();
    await page.getByRole('tab', { name: 'memory' }).click();
  };
  try {
    await page.locator('.shell').waitFor();
    await size(1280, 800);
    await page.evaluate('window.orquel.app.recoveryStatus()');
    await page.getByRole('button', { name: 'use local models' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'start' }).click();
    await expect(page.getByRole('contentinfo')).toContainText('ollama');

    // Memory: empty, then facts added with Enter, one edited, one removed after a confirm.
    await memoryTab();
    await expect(page.getByText('no facts yet.')).toBeVisible({ timeout: 15_000 });
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-memory-empty.png') });
    const input = page.getByRole('textbox', { name: 'new fact' });
    await input.fill('I write TypeScript and prefer short answers with the code first.');
    await input.press('Enter');
    const status = page.locator('.memory-page .status-line');
    await expect(status).toHaveText('fact added.');
    await expect(input).toHaveValue('');
    await input.fill('My timezone is Europe/Madrid.');
    await input.press('Enter');
    await expect(page.locator('.memory-row')).toHaveCount(2);
    await input.fill('Temporary fact to remove.');
    await input.press('Enter');
    await expect(page.locator('.memory-row')).toHaveCount(3);
    await page.getByRole('button', { name: 'edit fact: My timezone is Europe/Madrid.' }).click();
    const edit = page.getByRole('textbox', { name: 'edit fact' });
    await expect(edit).toBeFocused();
    await edit.fill('My timezone is Europe/Madrid (CET).');
    await edit.press('Enter');
    await expect(status).toHaveText('fact saved.');
    await page.getByRole('button', { name: 'remove fact: Temporary fact to remove.' }).click();
    await page
      .getByRole('dialog', { name: 'remove this fact?' })
      .getByRole('button', { name: 'remove' })
      .click();
    await expect(page.locator('.memory-row')).toHaveCount(2);
    // Too long: the counter says so and add stays off; nothing is trimmed.
    await input.fill('x'.repeat(501));
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: 'add', exact: true })).toBeDisabled();
    await input.fill('');
    await axe(page);
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const)
      for (const t of ['night', 'day'] as const) {
        await theme(page, t);
        await memoryTab();
        await size(w, h);
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-memory.png`) });
        expect(await rowsDoNotOverlap(page, '.memory-row')).toEqual([]);
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
      }
    await theme(page, 'night');
    await size(1280, 800);

    // A project with memory on (off by default).
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
    }, folder);
    await page.getByRole('button', { name: 'projects', exact: true }).click();
    await page.getByRole('button', { name: 'add folder' }).click();
    await expect(page.locator('.project-row')).toHaveCount(1, { timeout: 15_000 });
    const memoryBox = page.getByRole('checkbox', { name: 'chats in notes-site send your memory' });
    await expect(memoryBox).not.toBeChecked();
    await memoryBox.check();
    await expect(page.getByText('notes-site: its chats now send your memory.')).toBeVisible();
    expect(await rowsDoNotOverlap(page, '.project-row')).toEqual([]);
    await page.screenshot({ path: join(SHOTS, '1280-night-projects-memory.png') });

    // In a chat of that project the facts reach the model and show with the answer.
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await page.keyboard.press('Control+k');
    await page
      .getByRole('dialog', { name: 'model' })
      .getByRole('option', { name: /qwen3:14b/ })
      .dblclick();
    await page.getByRole('combobox', { name: 'project', exact: true }).selectOption({
      label: 'notes-site',
    });
    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('make me a page');
    await box.press('Enter');
    await expect(page.getByText('And the notes:')).toBeVisible();
    const system = seen.at(-1)?.messages[0];
    expect(system?.role).toBe('system');
    expect(system?.content).toContain('- My timezone is Europe/Madrid (CET).');
    const used = page.locator('.answer-memory').last();
    await expect(used).toContainText('memory: 2 facts');
    await used.locator('summary').click();
    await expect(used).toContainText('I write TypeScript');
    await page.screenshot({ path: join(SHOTS, '1280-night-memory-in-chat.png') });
    await axe(page);

    // Unticked, the provider never gets them, and the answer says so.
    await memoryTab();
    await page.locator('.memory-provider', { hasText: 'ollama' }).getByRole('checkbox').uncheck();
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await box.fill('again');
    await box.press('Enter');
    await expect(page.locator('.answer-memory').last()).toHaveText(
      'memory: not sent, this provider is unticked in skills › memory.',
    );
    expect(JSON.stringify(seen.at(-1)?.messages)).not.toContain('Europe/Madrid');

    // Artifacts: the answer lists its HTML and Markdown; each opens in a tab of its own.
    // The memory note shows while streaming, previews only once saved: wait for both answers.
    await expect(page.getByRole('list', { name: 'previews in this answer' })).toHaveCount(2);
    const previews = page.getByRole('list', { name: 'previews in this answer' }).last();
    await expect(previews.getByRole('button')).toHaveText(['▸ Counter', '▸ Release notes']);
    await previews.getByRole('button', { name: 'open preview: Counter' }).click();
    await expect(page.getByRole('tab', { name: /Counter/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const frame = page.frameLocator('iframe.artifact-frame');
    await expect(frame.locator('#out')).toHaveText('script ran');
    await page.waitForTimeout(1500);
    // No request of any kind (WebRTC included) left the frame, and the frame stayed on its artifact.
    expect(hits).toEqual([]);
    expect(
      await page.locator('iframe.artifact-frame').evaluate((f) => (f as HTMLIFrameElement).src),
    ).toMatch(/^artifact:\/\/view\//);
    // The app itself cannot be reached from the frame (opaque origin).
    expect(
      await frame.locator('body').evaluate(() => {
        try {
          return String((parent as Window & { orquel?: unknown }).orquel);
        } catch {
          return 'blocked';
        }
      }),
    ).toBe('blocked');
    // Nor can it write the clipboard: only the app's own page may.
    expect(
      await frame.locator('body').evaluate(() =>
        navigator.clipboard.writeText('from the page').then(
          () => 'ok',
          () => 'refused',
        ),
      ),
    ).toBe('refused');
    await expect(page.getByText('no network: it runs on its own here')).toBeVisible();
    // Its own renderer process: a busy loop in a model's page cannot freeze the app.
    const pids = await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows()[0]?.webContents.mainFrame;
      const art = main?.framesInSubtree.find((f) => f.url.startsWith('artifact:'));
      return [main?.osProcessId, art?.osProcessId];
    });
    expect(pids[1]).toBeDefined();
    expect(pids[1]).not.toBe(pids[0]);
    await axe(page);
    await page.screenshot({ path: join(SHOTS, '1280-night-artifact-html.png') });
    // Moving itself anywhere is refused too (the frame shows an error, the app stays put).
    await frame.locator('body').evaluate((_, url) => {
      location.href = url;
    }, `http://127.0.0.1:${SITE}/self`);
    await page.waitForTimeout(500);
    expect(hits).toEqual([]);
    await expect(page.locator('.shell')).toBeVisible();
    expect(errors).toEqual([]);

    // artifact:// serves only HTML blocks of saved answers: anything else is a 404.
    expect(
      await app.evaluate(async ({ net }) => {
        const res = await net.fetch('artifact://view/00000000-0000-4000-8000-000000000000/0');
        return res.status;
      }),
    ).toBe(404);

    // Back to the chat, then the Markdown: drawn by our own reader, links never open.
    await page
      .getByRole('tab', { name: /make me a page|again|new conversation/ })
      .first()
      .click();
    await previews.getByRole('button', { name: 'open preview: Release notes' }).click();
    const doc = page.locator('.artifact-markdown');
    await expect(doc.getByRole('heading', { name: 'Release notes' })).toBeVisible();
    await expect(doc.locator('strong')).toHaveText('bold');
    await expect(doc.getByRole('table')).toContainText('value');
    await expect(doc.locator('a')).toHaveCount(0);
    await expect(doc).toContainText('link (https://example.com)');
    // Copy: the app's own page may write the clipboard (an artifact's frame may not).
    await page.getByRole('button', { name: 'copy source' }).click();
    await expect(page.getByRole('button', { name: 'copied' })).toBeVisible();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain(
      '# Release notes',
    );
    await axe(page);
    expect(errors).toEqual([]);
    for (const t of ['night', 'day'] as const) {
      await theme(page, t);
      await page.getByRole('button', { name: 'conversations', exact: true }).click();
      for (const [w, h] of [
        [960, 640],
        [1920, 1080],
      ] as const) {
        await size(w, h);
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(SHOTS, `${w}-${t}-artifact-markdown.png`) });
        expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(
          true,
        );
      }
    }

    // From a conversation in its own window, a preview opens as a tab of the main window.
    await theme(page, 'night');
    await page.getByRole('button', { name: 'conversations', exact: true }).click();
    await page.getByRole('tab', { name: /make me a page/ }).click();
    const opened = app.waitForEvent('window');
    await page.getByRole('button', { name: 'open in its own window' }).click();
    const own = await opened;
    await own.locator('.shell-detached').waitFor();
    // Both answers on screen first, so "last" is the same answer the main window opened.
    const ownPreviews = own.getByRole('list', { name: 'previews in this answer' });
    await expect(ownPreviews).toHaveCount(2);
    await ownPreviews.last().getByRole('button', { name: 'open preview: Counter' }).click();
    // The tab already open for that block comes forward; no second one is made.
    await expect(page.getByRole('tab', { name: /Counter/, selected: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Counter/ })).toHaveCount(1);
    await expect(page.locator('iframe.artifact-frame')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    rmSync(WORK, { recursive: true, force: true });
  }
});
