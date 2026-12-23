import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, type Lang } from './site';

/** The docs in reading order. `index` is /docs itself. */
export const DOC_GROUPS = [
  { id: 'start', pages: ['index', 'install', 'first-steps', 'providers'] },
  {
    id: 'use',
    pages: [
      'conversations',
      'tasks',
      'projects',
      'permissions',
      'browser',
      'skills',
      'spend',
      'background',
    ],
  },
  { id: 'reference', pages: ['shortcuts', 'data', 'troubleshooting'] },
] as const;

export const DOCS: readonly string[] = DOC_GROUPS.flatMap((g) => g.pages);
export const PROSE = ['security', 'privacy', 'legal'] as const;

export const docPath = (page: string) => (page === 'index' ? '/docs' : `/docs/${page}`);

/** Every path of the site below the home page, without its language. */
export const PATHS = [...DOCS.map(docPath), '/changelog', ...PROSE.map((p) => `/${p}`)];

// Read while the site is built, never on the server: no need to ship the repository with it.
const ROOT = join(/* turbopackIgnore: true */ process.cwd(), '../..');
export const readRoot = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** Some pages are the repository's own files, so there is one text to keep right, not two. */
const fromRepo: Record<string, string> = { '/docs/install': 'INSTALL', '/privacy': 'PRIVACY' };

export function sourceOf(lang: Lang, path: string) {
  const root = fromRepo[path];
  if (root) return lang === 'en' ? `${root}.md` : `${root}.${lang}.md`;
  return `apps/web/content/${lang}${path === '/docs' ? '/docs/index' : path}.md`;
}

export type Page = {
  title: string;
  description: string;
  body: string;
  headings: { id: string; text: string }[];
  source: string;
};

const plain = (md: string) => md.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '');

export const slugify = (text: string) =>
  plain(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** First line `# title`, then an introduction, then the text from the first `##` on. */
export function parsePage(md: string, source: string): Page {
  const text = md
    .replace(/\r\n?/g, '\n')
    .replace(/^<sub>.*<\/sub>\n/gm, '')
    .replace(/<kbd>(.*?)<\/kbd>/g, '`$1`');
  const at = text.search(/^## /m);
  const intro = text.slice(0, at);
  const title = /^# (.+)$/m.exec(intro)?.[1];
  const description = plain(intro.replace(/^# .+$/m, ''))
    .trim()
    .replace(/\s*\n\s*/g, ' ');
  if (at < 0 || !title || !description)
    throw new Error(`${source}: needs a # title, an introduction and a ## section`);
  const body = text.slice(at);
  const headings = [...body.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^## (.+)$/gm)].map((m) => ({
    id: slugify(m[1] ?? ''),
    text: plain(m[1] ?? ''),
  }));
  return { title: title.toLowerCase(), description, body, headings, source };
}

export function readPage(lang: Lang, path: string): Page {
  const source = sourceOf(lang, path);
  return parsePage(readRoot(source), source);
}

/** Text to look through: no code marks, tables as words. */
export const searchText = (page: Page) =>
  plain(page.body)
    .replace(/^\|[-| ]+\|$/gm, '')
    .replace(/[|#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Where a link written in a Markdown file goes on the website. */
export function resolveLink(url: string) {
  const page: Record<string, string> = {
    'INSTALL.md': '/docs/install',
    'INSTALL.es.md': '/docs/install',
    'SECURITY.md': '/security',
    'PRIVACY.md': '/privacy',
    'SUPPORT.md': '/docs/troubleshooting',
  };
  if (page[url]) return page[url];
  if (/^(https:\/\/|\/|#)/.test(url)) return url;
  return `${REPO}/blob/main/${url}`;
}
