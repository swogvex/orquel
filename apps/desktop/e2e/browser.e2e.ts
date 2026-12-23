import AxeBuilder from '@axe-core/playwright';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The integrated browser end to end, against a local site: pages open in a tab of their own
// session, trackers never leave, links that open windows become tabs, other schemes never load,
// downloads wait in quarantine and are saved marked as from the internet.

const MAIN = join(__dirname, '../out/main/index.js');
const SHOTS = join(__dirname, '../../../test-results/screens');
const PORT = 11531;
const SITE = `127.0.0.1:${PORT}`;
/** Requests that reached the "tracker" (mapped to this server): must stay 0. */
let trackerHits = 0;
let server: Server | undefined;

const html = (title: string, body: string) =>
  `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.headers.host?.startsWith('www.google-analytics.com')) {
      trackerHits++;
      return res.writeHead(200).end();
    }
    if (req.url === '/file')
      return res
        .writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="report.txt"',
        })
        .end('quarantined content');
    if (req.url === '/second')
      return res.writeHead(200, { 'content-type': 'text/html' }).end(html('Second page', 'two'));
    res.writeHead(200, { 'content-type': 'text/html' }).end(
      html(
        'Home page',
        `<h1>home</h1>
         <img src="http://www.google-analytics.com:${PORT}/collect">
         <a id="pop" href="/second" target="_blank">pop</a>
         <a id="get" href="/file">get</a>`,
      ),
    );
  });
  await new Promise<void>((r) => server?.listen(PORT, '127.0.0.1', r));
});
test.afterAll(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

/** The web contents of the tab showing `fragment` (pages live outside Playwright's windows). */
const inPage = (app: ElectronApplication, fragment: string, script: string) =>
  app.evaluate(
    async ({ webContents }, [fragment, script]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith(fragment));
      return wc ? wc.executeJavaScript(script, true) : 'no-tab';
    },
    [fragment, script] as const,
  );
const views = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    (BrowserWindow.getAllWindows()[0]?.contentView.children ?? []).map((v) => v.getBounds()),
  );

test('browse, block trackers, pop-ups as tabs, quarantined downloads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-browser-'));
  const downloads = join(dir, 'Downloads');
  mkdirSync(downloads);
  const app = await electron.launch({
    args: [
      MAIN,
      `--user-data-dir=${join(dir, 'data')}`,
      '--lang=en-US',
      // The listed tracker resolves to this server, so a request that escaped would be counted.
      `--host-resolver-rules=MAP www.google-analytics.com 127.0.0.1`,
    ],
  });
  try {
    await app.evaluate(({ app: a }, path) => a.setPath('downloads', path), downloads);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'browser' }).click();

    // Empty profile: says whose profile it is and offers a tab.
    await expect(page.getByRole('heading', { name: 'personal' })).toBeVisible();
    await expect(page.getByText('agents never use it')).toBeVisible();
    await page.getByRole('button', { name: 'new tab', exact: true }).first().click();
    const address = page.getByRole('textbox', { name: 'address or search' });
    await expect(address).toBeFocused();
    await expect(page.getByRole('heading', { name: 'new tab' })).toBeVisible();

    // Other schemes are never opened from the address bar.
    await address.fill('file:///C:/Windows/win.ini');
    await address.press('Enter');
    await expect(page.getByRole('tab', { name: 'new tab' })).toBeVisible();

    await address.fill(`${SITE}/`);
    await address.press('Enter');
    await expect(page.getByRole('tab', { name: 'Home page' })).toBeVisible();
    await expect(page.getByText('1 tracker')).toBeVisible();
    expect(trackerHits).toBe(0);
    await expect(page.getByText('not secure')).toBeVisible();

    // The page sits exactly over the slot.
    const slot = await page.locator('#browser-page').boundingBox();
    const [bounds] = await views(app);
    expect(bounds && slot).toBeTruthy();
    expect(Math.abs((bounds?.x ?? 0) - (slot?.x ?? 0))).toBeLessThanOrEqual(1);
    expect(Math.abs((bounds?.width ?? 0) - (slot?.width ?? 0))).toBeLessThanOrEqual(1);

    // Every permission is refused; the page has no Node.
    expect(await inPage(app, `${SITE}/`, 'Notification.requestPermission()')).toBe('denied');
    expect(await inPage(app, `${SITE}/`, 'typeof require + typeof process')).toBe(
      'undefinedundefined',
    );
    // A page cannot send itself to a local file.
    await inPage(
      app,
      `${SITE}/`,
      "setTimeout(() => (location.href = 'file:///C:/Windows/win.ini')); 1",
    );
    await page.waitForTimeout(500);
    expect(await inPage(app, `${SITE}/`, 'location.protocol')).toBe('http:');

    // A page alone opens no tabs; a click opens one, of the same profile, in front.
    const open = await page.getByRole('tab').count();
    await inPage(app, `${SITE}/`, "document.getElementById('pop').click(); 1");
    await page.waitForTimeout(500);
    await expect(page.getByRole('tab')).toHaveCount(open);
    const at = JSON.parse(
      String(
        await inPage(
          app,
          `${SITE}/`,
          "(() => { const r = document.getElementById('pop').getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }); })()",
        ),
      ),
    ) as { x: number; y: number };
    await app.evaluate(
      ({ webContents }, { url, x, y }) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
        if (!wc) throw new Error('no tab');
        for (const type of ['mouseDown', 'mouseUp'] as const)
          wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
      },
      { url: `http://${SITE}/`, ...at },
    );
    await expect(page.getByRole('tab', { name: 'Second page' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByRole('tab', { name: 'Home page' }).click();

    // A download waits in quarantine; saved, it gets a free name and the internet zone mark.
    await inPage(app, `${SITE}/`, "document.getElementById('get').click(); 1");
    const row = page.locator('.browser-download', { hasText: 'report.txt' });
    await expect(row.getByText(/waiting/)).toBeVisible();
    expect(existsSync(join(downloads, 'report.txt'))).toBe(false);
    await row.getByRole('button', { name: 'save report.txt in downloads' }).click();
    await expect(row.getByText('saved in downloads')).toBeVisible();
    expect(readFileSync(join(downloads, 'report.txt'), 'utf8')).toBe('quarantined content');
    if (process.platform === 'win32')
      expect(readFileSync(join(downloads, 'report.txt:Zone.Identifier'), 'utf8')).toContain(
        'ZoneId=3',
      );

    // A second copy never overwrites the first.
    await inPage(app, `${SITE}/`, "document.getElementById('get').click(); 1");
    const second = page.locator('.browser-download', { hasText: 'report.txt' }).first();
    await second.getByRole('button', { name: 'save report.txt in downloads' }).click();
    await expect.poll(() => existsSync(join(downloads, 'report (1).txt'))).toBe(true);

    // A shortcut pressed in the page reaches the app: Ctrl T opens a tab.
    await app.evaluate(({ webContents }, site) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith(`${site}/`));
      wc?.focus();
      wc?.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['control'] });
    }, SITE);
    await expect(page.getByRole('tab')).toHaveCount(3);
    await expect(address).toBeFocused();

    // A server that refuses: the app's own error state, with a retry.
    await address.fill(`127.0.0.1:${PORT + 1}/`);
    await address.press('Enter');
    await expect(page.getByRole('alert')).toContainText('could not connect');
    expect(await views(app)).toHaveLength(0);

    // Leaving the section hides every page.
    await page.getByRole('tab', { name: 'Home page' }).click();
    await expect.poll(async () => (await views(app)).length).toBe(1);
    await page.getByRole('button', { name: 'settings' }).click();
    await expect.poll(async () => (await views(app)).length).toBe(0);
    await page.getByRole('button', { name: 'browser' }).click();
    await expect.poll(async () => (await views(app)).length).toBe(1);

    // Keyboard: Delete on a focused tab closes it.
    await page.getByRole('tab', { name: 'Home page' }).focus();
    await page.keyboard.press('Delete');
    await expect(page.getByRole('tab', { name: 'Home page' })).toHaveCount(0);

    // Legacy mode runs inside the page; the default mode opens a new page, which Electron cannot.
    const axe = await new AxeBuilder({ page })
      .setLegacyMode(true)
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations).toEqual([]);

    // Design review screenshots of the app's part (the page itself is a native view).
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => {
          const win = BrowserWindow.getAllWindows()[0];
          win?.unmaximize();
          win?.setContentSize(w, h);
        },
        [w, h] as const,
      );
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(SHOTS, `${w}-night-browser.png`) });
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('browser screens at 150 % text, night and day, by keyboard only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-browser-'));
  const app = await electron.launch({
    // Windows display scaling at 150 %.
    args: [
      MAIN,
      `--user-data-dir=${join(dir, 'data')}`,
      '--lang=en-US',
      '--force-device-scale-factor=1.5',
    ],
  });
  const shots = async (name: string) => {
    for (const [w, h] of [
      [960, 640],
      [1280, 800],
      [1920, 1080],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => {
          const win = BrowserWindow.getAllWindows()[0];
          win?.unmaximize();
          win?.setContentSize(w, h);
        },
        [w, h] as const,
      );
      await page.waitForTimeout(200);
      expect(await page.evaluate('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
      const theme = await page.locator('html').getAttribute('data-theme');
      await page.screenshot({ path: join(SHOTS, `${w}-${theme}-${name}-150.png`) });
    }
  };
  const page = await app.firstWindow();
  try {
    expect(await page.evaluate('devicePixelRatio')).toBeGreaterThanOrEqual(1.5);
    for (const theme of ['night', 'day'] as const) {
      await page.getByRole('button', { name: 'settings', exact: true }).click();
      await page
        .getByRole('navigation', { name: 'settings sections' })
        .getByRole('button', { name: 'appearance' })
        .click();
      await page
        .getByRole('radiogroup', { name: 'theme' })
        .getByText(theme, { exact: true })
        .click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByRole('button', { name: 'browser', exact: true }).focus();
      await page.keyboard.press('Enter');
      if (theme === 'night') {
        await expect(page.getByRole('heading', { name: 'personal' })).toBeVisible();
        await shots('browser-empty');
        // Keyboard only: Ctrl T, type the address, Enter; Ctrl L comes back to the address. Main is
        // kept busy so the new tab arrives only after the typing and the Enter, as on a slow PC:
        // none of it may be lost, and the address must open in the new tab.
        const busy = () =>
          app.evaluate(() => {
            setTimeout(() => {
              const end = Date.now() + 1500;
              while (Date.now() < end);
            });
          });
        const address = page.getByRole('textbox', { name: 'address or search' });
        await busy();
        await page.keyboard.press('Control+t');
        await page.keyboard.type(`${SITE}/`);
        await page.keyboard.press('Enter');
        await expect(page.getByRole('tab', { name: 'Home page' })).toBeVisible();
        await busy();
        await page.keyboard.press('Control+t');
        await page.keyboard.type(`127.0.0.1:${PORT + 1}/`);
        await page.keyboard.press('Enter');
        await expect(page.getByRole('alert')).toContainText('could not connect');
        await expect(page.getByRole('tab')).toHaveCount(2);
        await page.keyboard.press('Control+l');
        await expect(address).toBeFocused();
      }
      await page.getByRole('tab', { name: 'Home page' }).click();
      await shots('browser');
      await page.getByRole('tab', { name: /could not connect|127\.0\.0\.1/ }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      await shots('browser-error');
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
