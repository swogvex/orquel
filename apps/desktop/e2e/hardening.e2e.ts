import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Regression tests for the provider-layer attacker pass: a hostile "OpenAI-compatible" server on
// this PC, and a tampered secrets file. Every check here was a real finding.

const MAIN = join(__dirname, '../out/main/index.js');
const PORT = 11496;
const OTHER = 11495;
const freshDir = () => mkdtempSync(join(tmpdir(), 'orquel-e2e-'));

let server: Server | undefined;
let other: Server | undefined;
const seenAuth: string[] = [];
let otherHits = 0;

test.beforeAll(async () => {
  other = createServer((_req, res) => {
    otherHits++;
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
  });
  server = createServer((req, res) => {
    seenAuth.push(req.headers.authorization ?? '');
    if (req.url === '/huge/v1/models') {
      // 50 MB of "models": more than any real list, refused before parsing.
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"object":"list","data":[');
      const item = JSON.stringify({ id: 'x'.repeat(1000), object: 'model' }) + ',';
      for (let i = 0; i < 50_000; i++) res.write(item);
      return res.end('{"id":"last"}]}');
    }
    if (req.url === '/redirect/v1/models')
      return res.writeHead(302, { location: `http://127.0.0.1:${OTHER}/v1/models` }).end();
    if (req.url?.endsWith('/models'))
      return res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ object: 'list', data: [{ id: 'endless', object: 'model' }] }));
    // Endless stream: 100 000 characters every few milliseconds, never finishing.
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const line = `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'endless', choices: [{ index: 0, delta: { content: 'x'.repeat(100_000) }, finish_reason: null }] })}\n\n`;
    const timer = setInterval(() => res.write(line), 2);
    req.on('close', () => clearInterval(timer));
  });
  await new Promise<void>((r) => other?.listen(OTHER, '127.0.0.1', () => r()));
  await new Promise<void>((r) => server?.listen(PORT, '127.0.0.1', () => r()));
});
test.afterAll(() => {
  server?.closeAllConnections();
  server?.close();
  other?.close();
});

async function launch(dir: string) {
  const app = await electron.launch({ args: [MAIN, `--user-data-dir=${dir}`, '--lang=en-US'] });
  const page = await app.firstWindow();
  await page.locator('.shell').waitFor();
  await page.evaluate('window.orquel.app.recoveryStatus()');
  return { app, page };
}
const call = (page: Page, js: string) =>
  page.evaluate(`(async () => { const o = window.orquel; ${js} })()`);

test('an endless stream is cut short and the window stays alive', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    await call(
      page,
      `await o.accounts.connect({ provider: 'custom', alias: 'bad', key: null, preferred: true, baseUrl: 'http://127.0.0.1:${PORT}/v1' })`,
    );
    await page.reload();
    await page.locator('.chip').waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('option', { name: /endless/ }).dblclick();
    const box = page.getByRole('combobox', { name: 'message' });
    await box.fill('go');
    await box.press('Enter');
    const log = page.getByRole('log', { name: 'messages' });
    await expect(log.getByText(/cut short/)).toBeVisible({ timeout: 60_000 });
    // Still responsive afterwards.
    await box.fill('/ne');
    await expect(page.getByRole('option', { name: /\/new/ })).toBeVisible();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('huge model lists and redirects are refused', async () => {
  const dir = freshDir();
  const { app, page } = await launch(dir);
  try {
    const huge = await call(
      page,
      `return o.accounts.test({ provider: 'custom', key: null, baseUrl: 'http://127.0.0.1:${PORT}/huge/v1' })`,
    );
    expect(huge).toMatchObject({ ok: false, error: { kind: 'bad_request' } });
    const moved = await call(
      page,
      `return o.accounts.test({ provider: 'custom', key: null, baseUrl: 'http://127.0.0.1:${PORT}/redirect/v1' })`,
    );
    expect(moved).toMatchObject({ ok: false });
    expect(otherHits).toBe(0);
    // https to the local network or cloud metadata is refused before any request.
    const metadata = await call(
      page,
      `return o.accounts.test({ provider: 'custom', key: null, baseUrl: 'https://169.254.169.254/v1' }).then(() => 'sent', () => 'refused')`,
    );
    expect(metadata).toBe('refused');
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the database key never leaves as an API key, even from a tampered secrets file', async () => {
  const dir = freshDir();
  let { app, page } = await launch(dir);
  let accountId = '';
  try {
    const account = (await call(
      page,
      `return o.accounts.connect({ provider: 'custom', alias: 'x', key: 'sk-test-1234567890abcd', preferred: true, baseUrl: 'http://127.0.0.1:${PORT}/v1' })`,
    )) as { id: string };
    accountId = account.id;
    await app.close();
    // Copy the sealed database key into the account's slot, as someone with write access could.
    const file = join(dir, 'secrets.json');
    const secrets = JSON.parse(readFileSync(file, 'utf8')) as { entries: Record<string, string> };
    const dbKey = secrets.entries['core:database-key'];
    expect(dbKey).toBeTruthy();
    secrets.entries[`account:${accountId}`] = dbKey ?? '';
    writeFileSync(file, JSON.stringify(secrets));

    ({ app, page } = await launch(dir));
    seenAuth.length = 0;
    const result = await call(
      page,
      `return o.models.list('${accountId}', true).then(() => 'sent', (e) => String(e))`,
    );
    expect(result).toContain('key-missing');
    expect(seenAuth.filter((a) => /^Bearer [0-9a-f]{64}$/.test(a))).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
