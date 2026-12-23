'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRef } from 'react';
import { href, otherLang, REPO, type Content, type Lang } from '../lib/site';
import { Logo } from './Logo';

const LINKS = [
  ['how', '/#how'],
  ['docs', '/docs'],
  ['security', '/security'],
  ['pricing', '/#pricing'],
  ['changelog', '/changelog'],
] as const;

export function Header({ lang, t }: { lang: Lang; t: Content['nav'] }) {
  const path = usePathname();
  const menu = useRef<HTMLUListElement>(null);
  const isHere = (to: string) => path === to || path.startsWith(`${to}/`);
  return (
    <header className="site-header">
      <a className="skip" href="#content">
        {t.skip}
      </a>
      <div className="wrap site-bar">
        <Link className="site-home" href={href(lang, '/')} aria-label={t.home}>
          <Logo />
        </Link>
        <nav aria-label={t.label}>
          {/* One list for every width: a popover while it does not fit, a row when it does. */}
          <button type="button" className="button menu-button" popoverTarget="site-menu">
            {t.menu}
          </button>
          <ul
            ref={menu}
            id="site-menu"
            className="site-menu"
            popover="auto"
            onClick={(e) => {
              if (e.target instanceof HTMLAnchorElement) menu.current?.hidePopover();
            }}
          >
            {LINKS.map(([id, to]) => (
              <li key={id}>
                <Link
                  href={href(lang, to)}
                  aria-current={!to.includes('#') && isHere(href(lang, to)) ? 'page' : undefined}
                >
                  {t[id]}
                </Link>
              </li>
            ))}
            <li>
              <a href={REPO}>github</a>
            </li>
          </ul>
        </nav>
        <div className="site-tools">
          <ThemeButton t={t} />
          <nav aria-label={t.language} className="langs">
            {(['en', 'es'] as const).map((l) =>
              l === lang ? (
                <span key={l} aria-current="true">
                  {l}
                </span>
              ) : (
                // Each language has its own document, so this is a full page load.
                <a key={l} href={otherLang(path)} hrefLang={l} lang={l}>
                  {l}
                </a>
              ),
            )}
          </nav>
          <Link className="button header-cta" href={href(lang, '/#install')}>
            {t.download}
          </Link>
        </div>
      </div>
    </header>
  );
}

/** Night or day. Until it is used, the site follows the system (see the script in Shell). */
function ThemeButton({ t }: { t: Content['nav'] }) {
  return (
    <button
      type="button"
      className="theme-button"
      onClick={() => {
        const root = document.documentElement;
        const next = root.dataset['theme'] === 'day' ? 'night' : 'day';
        root.dataset['theme'] = next;
        try {
          localStorage.setItem('theme', next);
        } catch {
          // Storage is off: the choice lasts until the page is left.
        }
      }}
    >
      {/* Both are in the page and CSS shows one: the server cannot know the theme. */}
      <span className="to-day" title={t.toDay}>
        <span className="visually-hidden">{t.toDay}</span>
        <Sun />
      </span>
      <span className="to-night" title={t.toNight}>
        <span className="visually-hidden">{t.toNight}</span>
        <Moon />
      </span>
    </button>
  );
}

const Sun = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="5" y="5" width="6" height="6" fill="currentColor" />
    <path
      d="M8 0v3M8 13v3M0 8h3M13 8h3M2.3 2.3l2 2M11.7 11.7l2 2M2.3 13.7l2-2M11.7 4.3l2-2"
      stroke="currentColor"
      strokeWidth="1.5"
    />
  </svg>
);
const Moon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M6 1.5A6.5 6.5 0 1 0 14.5 10 5.5 5.5 0 0 1 6 1.5Z" fill="currentColor" />
  </svg>
);
