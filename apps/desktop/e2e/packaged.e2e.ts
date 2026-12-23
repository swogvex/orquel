import { chromium, expect, test, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UPDATE_PUBLIC_KEY } from '../src/main/update-public-key';
import type { OrquelApi } from '../src/shared/ipc';

// The packaged app (`pnpm package`), as it is installed: things only true once it is packaged.
// Playwright's Electron driver needs --inspect, which the package switches off, so this one is
// driven through Chromium's own debugging port. CI always has a package; locally it may not exist.

const DIST = join(__dirname, '../dist/win-unpacked');
const EXE = join(DIST, 'orquel.exe');
const PROTOCOL = 'HKCU\\Software\\Classes\\orquel';
const temp = () => mkdtempSync(join(tmpdir(), 'orquel-packaged-'));
const saved = join(temp(), 'protocol.reg');
const running = new Set<ChildProcess>();

test.skip(!process.env['CI'] && !existsSync(EXE), 'no package: run pnpm package first');

// Starting the package claims orquel:// links for it; put back what this PC had.
test.beforeAll(() => {
  spawnSync('reg', ['export', PROTOCOL, saved, '/y']);
});
test.afterEach(() => {
  for (const child of running) child.kill();
  running.clear();
});
test.afterAll(() => {
  spawnSync('reg', ['delete', PROTOCOL, '/f']);
  if (existsSync(saved)) spawnSync('reg', ['import', saved]);
});

function start(exe: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(exe, args, { env: { ...process.env, ...env } });
  running.add(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output };
}

async function open(env: NodeJS.ProcessEnv = {}, extra: string[] = [], exe = EXE) {
  const userData = temp();
  const run = start(
    exe,
    [`--user-data-dir=${userData}`, '--lang=en-US', '--remote-debugging-port=0', ...extra],
    env,
  );
  const portFile = join(userData, 'DevToolsActivePort');
  await expect.poll(() => existsSync(portFile), { timeout: 20_000 }).toBe(true);
  const [port] = readFileSync(portFile, 'utf8').split('\n');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  if (!context) throw new Error('no context');
  const page = context.pages()[0] ?? (await context.waitForEvent('page'));
  await page.locator('.shell').waitFor();
  return { ...run, page, userData };
}
const api = <T>(page: Page, fn: (o: OrquelApi) => Promise<T>) =>
  page.evaluate(`(${fn.toString()})(window.orquel)`) as Promise<T>;

test('the packaged app starts, stores encrypted data and ignores development switches', async () => {
  const { page, userData, output } = await open(
    {
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:9/',
      NODE_OPTIONS: '--require=./does-not-exist.js',
      ORQUEL_TEST_HELLO: 'verified',
      ORQUEL_TEST_UPDATES: 'C:/does-not-exist.yml',
      ORQUEL_TEST_UPDATE_KEY: 'not-a-key',
    },
    ['--inspect=0'],
  );
  expect(page.url()).toMatch(/^app:\/\/orquel\//);
  // No look on GitHub while this runs.
  await api(page, (o) => o.settings.set({ autoUpdate: false }));
  // The native SQLite module loads from outside the asar and writes a sealed database.
  await api(page, (o) => o.backup.create());
  const backups = await api(page, (o) => o.backup.list());
  expect(backups.filter((b) => b.reason === 'manual')).toHaveLength(1);
  expect(readFileSync(join(userData, 'orquel.db')).subarray(0, 6).toString()).not.toBe('SQLite');
  expect(output()).not.toContain('Debugger listening');
  // Nothing in an orquel:// link can be read as a switch: the link comes after "--".
  const command = spawnSync('reg', ['query', `${PROTOCOL}\\shell\\open\\command`, '/ve']);
  expect(command.stdout.toString()).toMatch(/orquel\.exe" "?--"? "%1"/);
  // The update key is the one built in, never the test's.
  const update = await page.evaluate(
    `new Promise((resolve) => window.orquel.updates.onChange((u) => resolve(u.state)))`,
  );
  expect(update).toBe(UPDATE_PUBLIC_KEY ? 'idle' : 'off');
});

// Started from a terminal or by a test, a program inherits its output; from the Start menu there is
// none, and 0.1.0-beta.1 first closed at once there. Windows' own service starts it the same way.
test('opens without a terminal, as from the Start menu, and stores its data', async () => {
  const userData = temp();
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ autoUpdate: false }));
  const command = `"${EXE}" "--user-data-dir=${userData}"`;
  const { stdout } = spawnSync('powershell', [
    '-NoProfile',
    '-Command',
    `(Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${command}'}).ProcessId`,
  ]);
  const pid = Number(stdout.toString());
  expect(pid).toBeGreaterThan(0);
  try {
    // Written by the core process once the key is safe on disk (~10 s on a first start).
    await expect
      .poll(() => existsSync(join(userData, 'orquel.db')), { timeout: 40_000 })
      .toBe(true);
  } finally {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)]);
  }
});

test('the exe cannot be used as a plain Node to run other code', async () => {
  const proof = join(temp(), 'ran.txt');
  const script = `require('fs').writeFileSync(${JSON.stringify(proof)}, 'ran')`;
  start(EXE, ['-e', script, `--user-data-dir=${temp()}`], { ELECTRON_RUN_AS_NODE: '1' });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  expect(existsSync(proof)).toBe(false);
});

test('a changed app.asar does not start', async () => {
  const copy = join(temp(), 'app');
  cpSync(DIST, copy, { recursive: true });
  const asar = join(copy, 'resources/app.asar');
  const bytes = readFileSync(asar);
  // Same length, one name inside the file index changed: only the integrity check can notice.
  const at = bytes.indexOf('trackers.txt');
  expect(at).toBeGreaterThan(0);
  bytes.write('trackerz.txt', at);
  writeFileSync(asar, bytes);
  const { child, output } = start(join(copy, 'orquel.exe'), [`--user-data-dir=${temp()}`]);
  const code = await new Promise<number | null>((resolve) => {
    child.once('exit', resolve);
    setTimeout(() => resolve(null), 15_000).unref();
  });
  expect(code, output()).not.toBeNull();
  expect(code).not.toBe(0);
  rmSync(copy, { recursive: true, force: true });
});

const installer = () => {
  const name = readdirSync(join(DIST, '..')).find((file) => /^orquel-setup-.*\.exe$/.test(file));
  if (!name) throw new Error('no installer');
  return join(DIST, '..', name);
};

test('the installer stays under its 120 MB budget', () => {
  expect(statSync(installer()).size).toBeLessThan(120 * 1024 * 1024);
});

test('installs for this user, updates in place, and uninstalls without touching the data', async () => {
  // It changes the PC it runs on, so only on CI, where Windows is new each time.
  test.skip(!process.env['CI'], 'installs the app: CI only');
  test.setTimeout(300_000);
  const home = join(process.env['LOCALAPPDATA'] ?? '', 'Programs/orquel');
  expect(spawnSync(installer(), ['/S'], { timeout: 90_000 }).status).toBe(0);
  const exe = join(home, 'orquel.exe');
  await expect.poll(() => existsSync(exe), { timeout: 30_000 }).toBe(true);

  const { child } = await open({}, [], exe);
  expect(spawnSync('reg', ['query', PROTOCOL]).status).toBe(0);
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await gone;

  // The folder an uninstaller would clear is the real one, not this test's --user-data-dir.
  const data = join(process.env['APPDATA'] ?? '', 'orquel');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'keep.txt'), 'mine');

  // An update, the way the app starts it once it has closed: silent, and it opens the app again.
  const cache = join(process.env['LOCALAPPDATA'] ?? '', 'orquel-updater');
  const isRunning = () =>
    spawnSync('tasklist', ['/FI', 'IMAGENAME eq orquel.exe', '/NH'], { encoding: 'utf8' }).stdout;
  expect(isRunning()).not.toContain('orquel.exe');
  spawnSync(installer(), ['--updated', '/S', '--force-run'], { timeout: 90_000 });
  await expect.poll(isRunning, { timeout: 60_000 }).toContain('orquel.exe');
  expect(spawnSync('reg', ['query', PROTOCOL]).status).toBe(0);
  expect(readFileSync(join(data, 'keep.txt'), 'utf8')).toBe('mine');
  expect(existsSync(cache)).toBe(true);
  spawnSync('taskkill', ['/F', '/T', '/IM', 'orquel.exe']);
  await expect.poll(isRunning).not.toContain('orquel.exe');

  // The uninstaller copies itself elsewhere and returns at once, so wait for its result.
  spawnSync(join(home, 'Uninstall orquel.exe'), ['/S'], { timeout: 60_000 });
  await expect.poll(() => existsSync(exe), { timeout: 60_000 }).toBe(false);
  await expect.poll(() => spawnSync('reg', ['query', PROTOCOL]).status).not.toBe(0);
  expect(readFileSync(join(data, 'keep.txt'), 'utf8')).toBe('mine');
  expect(existsSync(cache)).toBe(false);
});
