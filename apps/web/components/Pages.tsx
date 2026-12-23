import Link from 'next/link';
import { DOC_GROUPS, docPath, DOCS, readPage, searchText } from '../lib/pages';
import { versions } from '../lib/changelog';
import { content, formatDate, href, REPO, type Lang } from '../lib/site';
import { Contents } from './Contents';
import { DocsNav, type SearchEntry } from './DocsNav';
import { Obi } from '@orquel/ui/obi';
import { Prose } from './Prose';

export function DocsPage({ lang, path }: { lang: Lang; path: string }) {
  const { docs: t } = content[lang];
  const page = readPage(lang, path);
  const link = (p: string) => ({
    title: readPage(lang, docPath(p)).title,
    to: href(lang, docPath(p)),
  });
  const here = DOCS.findIndex((p) => docPath(p) === path);
  const [before, after] = [DOCS[here - 1], DOCS[here + 1]].map((p) => p && link(p));
  const group = DOC_GROUPS.find((g) => (g.pages as readonly string[]).includes(DOCS[here] ?? ''));
  return (
    <div className="wrap docs">
      <DocsNav
        t={t}
        index={`/search/${lang}`}
        groups={DOC_GROUPS.map((g) => ({ title: t.groups[g.id], pages: g.pages.map(link) }))}
      />
      <article>
        <p className="kicker">
          {t.title} / {group && t.groups[group.id]}
        </p>
        <h1>{page.title}</h1>
        <p className="lead">{page.description}</p>
        <Prose lang={lang} source={page.body} />
        <nav className="docs-turn" aria-label={`${t.previous} / ${t.next}`}>
          {before && (
            <Link href={before.to} rel="prev">
              <span>{t.previous}</span>
              {before.title}
            </Link>
          )}
          {after && (
            <Link href={after.to} rel="next">
              <span>{t.next}</span>
              {after.title}
            </Link>
          )}
        </nav>
      </article>
      <aside className="toc">
        <Contents label={t.onPage} headings={page.headings} />
        <a href={`${REPO}/blob/main/${page.source}`}>{t.edit}</a>
      </aside>
    </div>
  );
}

export function searchIndex(lang: Lang): SearchEntry[] {
  return DOCS.map((p) => {
    const page = readPage(lang, docPath(p));
    return {
      title: page.title,
      to: href(lang, docPath(p)),
      text: `${page.description} ${searchText(page)}`,
    };
  });
}

/** Security, privacy and the legal notice: one centred column. */
export function ProsePage({ lang, path }: { lang: Lang; path: string }) {
  const page = readPage(lang, path);
  return (
    <article className="wrap single">
      <h1>{page.title}</h1>
      <p className="lead">{page.description}</p>
      <Prose lang={lang} source={page.body} />
    </article>
  );
}

export function ChangelogPage({ lang }: { lang: Lang }) {
  const { changelog: t } = content[lang];
  return (
    <div className="wrap single changelog">
      <h1>
        {t.title}
        <span className="cursor live" aria-hidden="true">
          _
        </span>
      </h1>
      <p className="lead">{t.description}</p>
      <a className="more" href={href(lang, '/feed.xml')}>
        {t.rss}
      </a>
      {versions(lang).map((v) => (
        <article key={v.version} id={`v${v.version}`}>
          <header>
            <h2>{v.version}</h2>
            <p className="mute">
              <time dateTime={v.date}>{formatDate(lang, v.date)}</time> ·{' '}
              <span className="live">{v.beta ? t.beta : t.stable}</span>
            </p>
          </header>
          <Prose lang={lang} source={v.notes} anchors={false} />
          <details>
            <summary>{t.full}</summary>
            <div lang="en">
              <Prose lang={lang} source={v.full} anchors={false} />
            </div>
          </details>
          <a className="more" href={`${REPO}/releases/tag/v${v.version}`}>
            {t.github}
          </a>
        </article>
      ))}
    </div>
  );
}

export function NotFoundPage({ lang }: { lang: Lang }) {
  const { notFound: t } = content[lang];
  return (
    <div className="wrap single not-found">
      <Obi state="error" size={128} />
      <h1>
        <span className="mute">404</span> {t.title}
      </h1>
      <p className="lead">{t.body}</p>
      <Link className="button button-main button-big" href={href(lang, '/')}>
        {t.home}
      </Link>
      <Link className="more" href={href(lang, '/docs')}>
        {t.docs}
      </Link>
    </div>
  );
}
