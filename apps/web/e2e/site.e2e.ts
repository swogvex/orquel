import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** Every page, in both languages, as the sitemap lists them. */
const allPages = async (request: APIRequestContext) => {
  const xml = await (await request.get('/sitemap.xml')).text();
  const paths = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => new URL(m[1] ?? '').pathname);
  expect(paths.length).toBeGreaterThan(30);
  return paths;
};

/** Text cut by its box, and anything that sticks out of the page. */
const layoutProblems = (page: Page) =>
  page.evaluate(() => {
    const problems: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth)
      problems.push('the page scrolls sideways');
    for (const el of document.querySelectorAll('main *, header *, footer *')) {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      if (el.closest('.visually-hidden, .skip, pre, .md-table, .tour-tabs, .page-bar, svg'))
        continue;
      const box = el.getBoundingClientRect();
      if (box.width && (box.left < -1 || box.right > innerWidth + 1))
        problems.push(
          `off the page: ${el.className || el.tagName} ${el.textContent?.slice(0, 40)}`,
        );
      const { overflowX } = getComputedStyle(el);
      if (overflowX === 'visible' && el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        problems.push(
          `wider than its box: ${el.className || el.tagName} ${el.textContent?.slice(0, 40)}`,
        );
    }
    // Boxes of a fixed height: their text must fit inside.
    for (const el of document.querySelectorAll('.node, .gate, .hub li, .button'))
      if (el.scrollHeight > el.clientHeight + 1)
        problems.push(`taller than its box: ${el.textContent}`);
    return problems;
  });

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
};

for (const width of [360, 768, 1280]) {
  for (const lang of ['en', 'es']) {
    test(`every page fits at ${width}px, ${lang}`, async ({ page, request }) => {
      const errors = errorsOf(page);
      await page.setViewportSize({ width, height: 800 });
      for (const path of (await allPages(request)).filter(
        (p) => p.startsWith('/es') === (lang === 'es'),
      )) {
        const res = await page.goto(path);
        expect(res?.status(), path).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
        await expect(page.locator('h1')).toHaveCount(1);
        expect(await layoutProblems(page), path).toEqual([]);
      }
      expect(errors).toEqual([]);
    });
  }
}

for (const theme of ['dark', 'light'] as const) {
  test(`no accessibility problems, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    for (const path of [
      '/',
      '/es',
      '/docs/permissions',
      '/es/docs/install',
      '/changelog',
      '/privacy',
      '/nothing',
    ]) {
      await page.goto(path);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`),
        path,
      ).toEqual([]);
    }
  });
}

test('every link inside the site leads somewhere', async ({ page, request }) => {
  const seen = new Set<string>();
  const anchors = new Map<string, Set<string>>();
  const all = await allPages(request);
  for (const path of all) {
    await page.goto(path);
    anchors.set(
      path,
      new Set(await page.locator('[id]').evaluateAll((els) => els.map((e) => e.id))),
    );
    for (const to of await page
      .locator('a[href]')
      .evaluateAll((els) => els.map((a) => (a as HTMLAnchorElement).href)))
      if (new URL(to).origin === new URL(page.url()).origin)
        seen.add(new URL(to).pathname + new URL(to).hash);
  }
  const broken: string[] = [];
  for (const link of seen) {
    const [path = '', id] = link.split('#');
    const ids = anchors.get(path);
    if (ids ? id && !ids.has(decodeURIComponent(id)) : (await request.get(path)).status() !== 200)
      broken.push(link);
  }
  expect(broken).toEqual([]);
});

test('an unknown page is a 404 in its own language', async ({ page }) => {
  for (const [path, lang, words] of [
    ['/nothing', 'en', 'nothing at this seat'],
    ['/es/nada', 'es', 'no hay nada en este sitio'],
  ] as const) {
    const res = await page.goto(path);
    expect(res?.status()).toBe(404);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('h1')).toContainText(words);
  }
});

test('the files for machines answer', async ({ request }) => {
  for (const [path, type, words] of [
    ['/sitemap.xml', 'xml', '/es/docs/permissions'],
    ['/robots.txt', 'text/plain', 'Sitemap'],
    ['/feed.xml', 'xml', '0.1.0-beta.1'],
    ['/es/feed.xml', 'xml', '0.1.0-beta.1'],
    ['/llms.txt', 'text/', '/docs/providers'],
    ['/search/es', 'json', 'permisos'],
  ] as const) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type'], path).toContain(type);
    expect(await res.text(), path).toContain(words);
  }
  for (const path of ['/og/en/home', '/og/es/docs/permissions']) {
    const res = await request.get(path);
    expect(res.headers()['content-type'], path).toBe('image/png');
  }
  const home = await request.get('/');
  expect(home.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(home.headers()['set-cookie']).toBeUndefined();
});

test('the demo asks before writing, and denying writes nothing', async ({ page }) => {
  await page.goto('/#demo');
  const demo = page.locator('.demo');
  const height = (await demo.boundingBox())?.height;
  await demo.getByRole('button', { name: 'run this task' }).click();
  await demo.getByRole('button', { name: 'deny' }).click();
  await expect(demo).toContainText('Nothing was changed', { timeout: 15_000 });
  await demo.getByRole('button', { name: 'again' }).click();
  await demo.getByRole('button', { name: 'allow once' }).click();
  await expect(demo.getByRole('status')).toContainText('done', { timeout: 15_000 });
  // Nothing on the page may move while it runs.
  expect((await demo.boundingBox())?.height).toBe(height);
});

test('the theme is remembered', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await page.getByRole('button', { name: /day theme/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
  await page.goto('/es/docs');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'day');
});

test('docs search works from the keyboard, without accents', async ({ page }) => {
  await page.goto('/es/docs');
  await page.keyboard.press('/');
  await page.keyboard.type('sesion');
  await expect(page.getByRole('status').filter({ hasText: /\d+ resultados/ })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/es\/docs\/.+/);
});

test('the menus open on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/docs');
  await page.getByRole('button', { name: 'menu', exact: true }).click();
  await expect(page.getByRole('link', { name: 'pricing' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'all pages' }).click();
  await page
    .getByRole('navigation', { name: 'documentation' })
    .getByRole('link', { name: /permissions/i })
    .click();
  await expect(page).toHaveURL('/docs/permissions');
});

test('following the pointer never blocks the welcome field', async ({ page }) => {
  await page.goto('/');
  const box = await page.locator('.hero').boundingBox();
  if (!box) throw new Error('no hero');
  await page.evaluate(() => {
    const w = window as unknown as { long: number[] };
    w.long = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.long.push(e.duration))).observe({
      type: 'long-animation-frame',
    });
  });
  for (let i = 0; i < 60; i++) await page.mouse.move(200 + i * 14, box.y + 200 + (i % 9) * 20);
  const long = await page.evaluate(() => (window as unknown as { long: number[] }).long);
  // The browser reports frames over 50 ms; one can be noise on a busy PC.
  expect(long.length).toBeLessThanOrEqual(1);
});
