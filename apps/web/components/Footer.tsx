import Link from 'next/link';
import { content, href, REPO, type Lang } from '../lib/site';

export function Footer({ lang }: { lang: Lang }) {
  const { footer: t, nav } = content[lang];
  const columns = [
    [
      t.product,
      [
        [nav.how, '/#how'],
        [nav.pricing, '/#pricing'],
        [nav.changelog, '/changelog'],
        ['github', REPO],
      ],
    ],
    [
      t.help,
      [
        [nav.docs, '/docs'],
        [t.install, '/docs/install'],
        [t.report, `${REPO}/issues`],
        [t.rss, '/feed.xml'],
      ],
    ],
    [
      t.legal,
      [
        [nav.security, '/security'],
        [t.privacy, '/privacy'],
        [t.notice, '/legal'],
        [t.licence, `${REPO}/blob/main/LICENSE.md`],
      ],
    ],
  ] as [string, [string, string][]][];
  return (
    <footer className="site-footer">
      <div className="wrap footer-top">
        <div className="footer-call">
          <p>{t.call}</p>
          <Link className="button button-main" href={href(lang, '/#install')}>
            {t.cta}
          </Link>
        </div>
        <nav className="footer-links" aria-label={t.help}>
          {columns.map(([title, links]) => (
            <div key={title}>
              <h2>{title}</h2>
              <ul>
                {links.map(([label, to]) => (
                  <li key={to}>
                    {to.startsWith('/') && !to.endsWith('.xml') ? (
                      <Link href={href(lang, to)}>{label}</Link>
                    ) : (
                      <a href={to.startsWith('/') ? href(lang, to) : to}>{label}</a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="wrap">
        <p className="footer-word" aria-hidden="true">
          {[...'orquel_'].map((c, i) => (
            <span key={i} className={c === '_' ? 'live' : undefined}>
              {c}
            </span>
          ))}
        </p>
      </div>
      <div className="wrap footer-end">
        <span>© 2026 swogvex</span>
        <a href="mailto:git.swogvex@gmail.com">{t.contact}</a>
        <span>{t.made}</span>
      </div>
    </footer>
  );
}
