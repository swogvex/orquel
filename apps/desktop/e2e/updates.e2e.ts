import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signUpdate } from '../src/main/update-signature';

// Updates from a local server, signed here with a throwaway key (unpackaged builds only). The
// "installer" is a copy of Windows' own whoami.exe: it runs, prints a name and ends.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const EXE = readFileSync(join(process.env['SystemRoot'] ?? 'C:/Windows', 'System32/whoami.exe'));
const SHA512 = createHash('sha512').update(EXE).digest('base64');
// Newer than Electron's own version, which an unpackaged app reports as its own.
const VERSION = '999.1.0-beta.2';
const FILE = `orquel-setup-${VERSION}.exe`;
const NOTES = {
  en: '### Added\n\n- Updates from inside the app.\n- `code` and **bold** in the notes.\n\n### Fixed\n\n- A long line that has to wrap at the smallest window: tasks that were waiting for an approval kept their place in the queue after a restart.',
  es: '### Añadido\n\n- Actualizaciones desde la propia app.\n\n### Corregido\n\n- Las tareas que esperaban una aprobación conservan su sitio en la cola después de reiniciar.',
};
const signature = signUpdate({ version: VERSION, sha512: SHA512, notes: NOTES }, privateKey);
const release = (version = VERSION, sig = signature) =>
  [
    `version: ${version}`,
    'files:',
    `  - url: orquel-setup-${version}.exe`,
    `    sha512: ${SHA512}`,
    `    size: ${EXE.length}`,
    `path: orquel-setup-${version}.exe`,
    `sha512: ${SHA512}`,
    `orquel: ${JSON.stringify({ notes: NOTES, signature: sig })}`,
  ].join('\n');

let yml: string | null = null;
let exe = EXE;
const asked: { url: string; headers: IncomingHttpHeaders }[] = [];
const server = createServer((req, res) => {
  asked.push({ url: req.url ?? '', headers: req.headers });
  if (yml !== null && req.url?.includes('.yml')) res.end(yml);
  else if (req.url?.startsWith(`/${FILE}`) && !req.url.includes('blockmap')) res.end(exe);
  else res.writeHead(404).end();
});
const CACHE = `orquel-e2e-updater-${process.pid}`;
let config = '';
test.beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  config = join(mkdtempSync(join(tmpdir(), 'orquel-updates-')), 'app-update.yml');
  writeFileSync(
    config,
    `provider: generic\nurl: http://127.0.0.1:${port}\nupdaterCacheDirName: ${CACHE}\n`,
  );
});
test.afterAll(() => {
  server.close();
  rmSync(join(process.env['LOCALAPPDATA'] ?? tmpdir(), CACHE), { recursive: true, force: true });
});

async function launch(userData: string) {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${userData}`, '--lang=en-US'],
    env: {
      ...process.env,
      ORQUEL_TEST_UPDATES: config,
      ORQUEL_TEST_UPDATE_KEY: PUBLIC,
      ORQUEL_OLLAMA_URL: 'http://127.0.0.1:9',
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  await page.locator('.shell').waitFor();
  await page.evaluate('window.orquel.app.recoveryStatus()');
  const size = (width: number, height: number) =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) =>
        BrowserWindow.getAllWindows()[0]?.setContentSize(w ?? 0, h ?? 0),
      [width, height],
    );
  await size(1280, 800);
  await page
    .locator('.rail')
    .getByRole('button', { name: /settings/ })
    .click();
  await page.getByRole('navigation', { name: 'settings sections' }).getByText('updates').click();
  return { app, page, size };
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

test('settings › updates: refuses what is not signed, installs what is, and only on a click', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'orquel-e2e-'));
  const { app, page, size } = await launch(dir);
  const column = page.locator('.settings-column');
  const check = page.getByRole('button', { name: 'check now' });
  const shot = (name: string) => page.screenshot({ path: join(SHOTS, `updates-${name}.png`) });
  await expect(column).toContainText('not checked since orquel started');
  await shot('idle-1280');
  const row = () =>
    page
      .locator('.update-row')
      .evaluate((el) => ({ window: innerWidth, height: el.getBoundingClientRect().height }));
  const before = await row();

  // The server has nothing to say.
  await check.click();
  await expect(column).toContainText('the check could not finish');

  // An older version, even signed, is not offered.
  yml = release(
    '1.0.0',
    signUpdate({ version: '1.0.0', sha512: SHA512, notes: NOTES }, privateKey),
  );
  await check.click();
  await expect(column).toContainText('orquel is up to date');
  await expect(column).toContainText('last check: today');
  await shot('current-1280');

  // A newer one signed by someone else is never downloaded.
  const { privateKey: stranger } = generateKeyPairSync('ed25519');
  yml = release(VERSION, signUpdate({ version: VERSION, sha512: SHA512, notes: NOTES }, stranger));
  await check.click();
  await expect(column).toContainText('an update was refused');
  await shot('refused-1280');
  expect(asked.some((a) => a.url.includes('.exe'))).toBe(false);

  // The right signature with another file behind it.
  yml = release();
  exe = Buffer.concat([EXE, Buffer.from('x')]);
  await check.click();
  await expect.poll(() => asked.some((a) => a.url.includes('.exe'))).toBe(true);
  await expect(column).toContainText('an update was refused');
  exe = EXE;

  const checkButton = await check.elementHandle();
  await check.click();
  await expect(column).toContainText(`${VERSION} is ready`);
  await expect(column).toContainText('Updates from inside the app.');
  // The button just used is gone, not turned into one that installs.
  expect(await checkButton?.evaluate((el) => el.isConnected)).toBe(false);
  await expect(page.getByRole('button', { name: 'when I close', exact: true })).toBeVisible();
  // Same height in every state: nothing below moves.
  await expect.poll(row).toEqual(before);
  for (const theme of ['night', 'day'] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await shot(`ready-1280-${theme}`);
    await axe(page);
  }

  // Said once in the bar, until there is a choice.
  const bar = page.getByRole('contentinfo').getByRole('button', { name: /ready to install/ });
  await page
    .locator('.rail')
    .getByRole('button', { name: /conversations/ })
    .click();
  await shot('bar-1280');
  await bar.click();
  await page.getByRole('button', { name: 'when I close', exact: true }).click();
  await expect(column).toContainText('it is installed when you close orquel');
  await expect(bar).toBeHidden();
  await page.getByRole('button', { name: 'not when I close' }).click();
  await expect(bar).toBeVisible();

  await page.evaluate(`window.orquel.settings.set({ language: 'es' })`);
  await page.reload();
  await size(960, 640);
  await page
    .locator('.rail')
    .getByRole('button', { name: /ajustes/ })
    .click();
  await page.getByRole('navigation').getByText('actualizaciones').click();
  await expect(column).toContainText('Actualizaciones desde la propia app.');
  await shot('ready-960-es');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // No id of this PC, in the requests or on disk.
  expect(asked.length).toBeGreaterThan(5);
  for (const { headers } of asked) expect(headers['x-user-staging-id']).toBeUndefined();
  expect(existsSync(join(dir, '.updaterId'))).toBe(false);

  const closed = app.waitForEvent('close', { timeout: 30_000 });
  await page.getByRole('button', { name: 'actualizar y reiniciar' }).click();
  await closed;
  expect(readdirSync(join(dir, 'backups')).some((b) => b.endsWith('-migration'))).toBe(true);
});
