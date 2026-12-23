import { readdirSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

vi.spyOn(process, 'cwd').mockReturnValue(
  new URL('..', import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/, ''),
);
const { DOCS, PATHS, readPage, resolveLink } = await import('./pages');
const { versions } = await import('./changelog');
const { demoAt, demoIsStill } = await import('./demo');
const { LANGS, RELEASE, href, otherLang } = await import('./site');

it('keeps one address per page and language', () => {
  expect(href('es', '/')).toBe('/es');
  expect(href('es', '/#faq')).toBe('/es#faq');
  expect(href('es', '/docs')).toBe('/es/docs');
  for (const path of ['/', ...PATHS]) expect(otherLang(href('es', path))).toBe(path);
  expect(otherLang('/essay')).toBe('/es/essay');
});

it('reads every page in both languages, with the same sections and working links', () => {
  for (const path of PATHS.filter((p) => p !== '/changelog')) {
    const [en, es] = LANGS.map((lang) => readPage(lang, path));
    expect(es?.headings.length, path).toBe(en?.headings.length);
    for (const page of [en, es]) {
      expect(new Set(page?.headings.map((h) => h.id)).size, path).toBe(page?.headings.length);
      for (const [, url = ''] of page?.body.matchAll(/\]\(([^)]+)\)/g) ?? []) {
        const to = resolveLink(url);
        if (to.startsWith('/')) expect(PATHS, `${path} → ${url}`).toContain(to);
      }
    }
  }
});

it('lists every docs file in the menu', () => {
  for (const lang of LANGS) {
    const files = readdirSync(`${process.cwd()}/content/${lang}/docs`).map((f) => f.slice(0, -3));
    expect([...files, 'install'].sort()).toEqual([...DOCS].sort());
  }
});

it('has notes in both languages for every published version, and offers the newest one', () => {
  for (const lang of LANGS) {
    const list = versions(lang);
    expect(list.map((v) => v.version)).toContain(RELEASE.version);
    for (const v of list) expect(v.notes).toContain('### ');
  }
});

it('plays the demo: gemini never waits, gpt waits for claude, nothing goes on without an answer', () => {
  expect(demoAt(0, null).phase).toBe('idle');
  const stuck = demoAt(99, null);
  expect(stuck).toMatchObject({ phase: 'waiting', gemini: 3, gpt: 0, claude: { after: 0 } });
  expect(demoIsStill(stuck)).toBe(true);
  expect(demoIsStill(demoAt(3, null))).toBe(false);
  expect(demoAt(4, 3)).toMatchObject({ asking: false, gpt: 0 });
  const end = demoAt(20, 3);
  expect(end).toMatchObject({ phase: 'done', percent: 100, gpt: 3 });
  expect(demoIsStill(end)).toBe(true);
});
