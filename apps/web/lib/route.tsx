import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ChangelogPage, DocsPage, ProsePage } from '../components/Pages';
import { PATHS, readPage } from './pages';
import { content, href, LANGS, type Lang } from './site';

type Props = { params: Promise<{ slug: string[] }> };

export const titleOf = (lang: Lang, path: string) => {
  if (path === '/') return content[lang].meta;
  if (path === '/changelog') return content[lang].changelog;
  return readPage(lang, path);
};

export function pageMetadata(lang: Lang, path: string): Metadata {
  const { title, description } = titleOf(lang, path);
  const image = `/og/${lang}${path === '/' ? '/home' : path}`;
  return {
    // The home page's title already has the name.
    title: path === '/' ? { absolute: title } : title,
    description,
    alternates: {
      canonical: href(lang, path),
      languages: {
        ...Object.fromEntries(LANGS.map((l) => [l, href(l, path)])),
        'x-default': path,
      },
      types: { 'application/rss+xml': href(lang, '/feed.xml') },
    },
    openGraph: {
      title,
      description,
      url: href(lang, path),
      siteName: 'orquel',
      locale: lang === 'es' ? 'es_ES' : 'en_US',
      type: 'website',
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: { card: 'summary_large_image' },
  };
}

/** Every page below the home page, for one language: `app/(en)/[...slug]` and `app/es/[...slug]`. */
export function pagesFor(lang: Lang) {
  const pathOf = async ({ params }: Props) => {
    const path = `/${(await params).slug.join('/')}`;
    if (!PATHS.includes(path)) notFound();
    return path;
  };
  return {
    params: () => PATHS.map((path) => ({ slug: path.slice(1).split('/') })),
    metadata: async (props: Props) => pageMetadata(lang, await pathOf(props)),
    Page: async (props: Props) => {
      const path = await pathOf(props);
      if (path === '/changelog') return <ChangelogPage lang={lang} />;
      if (path.startsWith('/docs')) return <DocsPage lang={lang} path={path} />;
      return <ProsePage lang={lang} path={path} />;
    },
  };
}
