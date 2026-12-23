'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Content } from '../lib/site';

export type NavGroup = { title: string; pages: { title: string; to: string }[] };
export type SearchEntry = { title: string; to: string; text: string };

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Pages with every word of the query; those with it in the title go first. */
export function findPages(index: SearchEntry[], query: string) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return index
    .map((page) => {
      const title = fold(page.title);
      const text = fold(page.text);
      if (!words.every((w) => title.includes(w) || text.includes(w))) return null;
      const at = Math.max(0, text.indexOf(words[0] ?? '') - 30);
      return {
        ...page,
        inTitle: words.some((w) => title.includes(w)),
        excerpt: `${at ? '…' : ''}${page.text.slice(at, at + 90).trim()}…`,
      };
    })
    .filter((page) => page !== null)
    .sort((a, b) => Number(b.inTitle) - Number(a.inTitle));
}

/** The list of pages, with a search that replaces it while there is something typed. */
export function DocsNav({
  t,
  groups,
  index: indexUrl,
}: {
  t: Content['docs'];
  groups: NavGroup[];
  index: string;
}) {
  const path = usePathname();
  const box = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<SearchEntry[] | 'loading' | 'error' | null>(null);

  // Read once, when someone is about to search.
  const load = () => {
    if (index && index !== 'error') return;
    setIndex('loading');
    fetch(indexUrl)
      .then((r) => (r.ok ? (r.json() as Promise<SearchEntry[]>) : Promise.reject(new Error())))
      .then(setIndex, () => setIndex('error'));
  };

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, select');
      if (e.key !== '/' || typing || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      // On a narrow screen the list is a popover: open it first.
      if (box.current && !input.current?.checkVisibility()) box.current.showPopover();
      input.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const wanted = query.trim();
  const found = wanted && Array.isArray(index) ? findPages(index, wanted) : [];
  const message = !wanted
    ? ''
    : index === 'error'
      ? t.searchError
      : !Array.isArray(index)
        ? t.searchLoading
        : found.length
          ? `${found.length} ${found.length === 1 ? t.result : t.results}`
          : `${t.searchNone} “${wanted}”`;

  return (
    <div className="docs-side">
      <button type="button" className="button docs-menu" popoverTarget="docs-nav">
        {t.menu}
      </button>
      <nav
        ref={box}
        id="docs-nav"
        className="docs-nav"
        popover="auto"
        aria-label={t.nav}
        onClick={(e) => {
          if (
            e.target instanceof Element &&
            e.target.closest('a') &&
            box.current?.matches(':popover-open')
          )
            box.current.hidePopover();
        }}
      >
        <search>
          <label className="docs-search">
            <span aria-hidden="true">/</span>
            <input
              ref={input}
              type="search"
              value={query}
              placeholder={t.search}
              aria-label={t.search}
              autoComplete="off"
              onFocus={load}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  setQuery('');
                }
              }}
            />
          </label>
          <p className="docs-found" role="status">
            {message}
          </p>
        </search>
        {wanted ? (
          <ul className="docs-results">
            {found.map((page) => (
              <li key={page.to}>
                <Link href={page.to} onClick={() => setQuery('')}>
                  <b>{page.title}</b>
                  <span>{page.excerpt}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          groups.map((group) => (
            <div key={group.title}>
              <h2>{group.title}</h2>
              <ul>
                {group.pages.map((page) => (
                  <li key={page.to}>
                    <Link href={page.to} aria-current={path === page.to ? 'page' : undefined}>
                      {page.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </nav>
    </div>
  );
}
