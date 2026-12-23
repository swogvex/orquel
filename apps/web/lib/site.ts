import en from '../content/en/site.json';
import es from '../content/es/site.json';
import release from '../content/release.json';

export const LANGS = ['en', 'es'] as const;
export type Lang = (typeof LANGS)[number];
export type Content = typeof en;

/** English is the source: TypeScript refuses a Spanish file with another shape. */
export const content: Record<Lang, Content> = { en, es };

export const SITE_URL = process.env.SITE_URL ?? 'https://orquel.dev';
export const REPO = 'https://github.com/swogvex/orquel';

const file = `orquel-setup-${release.version}.exe`;
export const RELEASE = {
  ...release,
  file,
  url: `${REPO}/releases/download/v${release.version}/${file}`,
  command: `Get-FileHash .\\${file} -Algorithm SHA256`,
};

/** English lives at the root and Spanish under /es: `/docs` → `/es/docs`, `/#faq` → `/es#faq`. */
export const href = (lang: Lang, path: string) =>
  lang === 'en' ? path : `/es${path.replace(/^\/(?=#|$)/, '')}`;

/** The same page in the other language. */
export const otherLang = (path: string) =>
  /^\/es(\/|$)/.test(path) ? path.slice(3) || '/' : href('es', path);

export const formatDate = (lang: Lang, iso: string) =>
  new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

export const formatSize = (lang: Lang, bytes: number) =>
  `${new Intl.NumberFormat(lang, { maximumFractionDigits: 0 }).format(bytes / 1024 / 1024)} MB`;
