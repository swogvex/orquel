import { readRoot } from './pages';
import type { Lang } from './site';

export type Version = {
  version: string;
  date: string;
  beta: boolean;
  /** Short notes in the visitor's language. */
  notes: string;
  /** Every change, as written in CHANGELOG.md (English). */
  full: string;
};

/** Published versions, newest first: "## [1.2.3] - 2026-01-31". Unreleased work is not listed. */
export function parseChangelog(md: string) {
  const parts = md.replace(/\r\n?/g, '\n').split(/^## \[(\d[^\]]*)\] - (\d{4}-\d{2}-\d{2})$/m);
  const out: { version: string; date: string; full: string }[] = [];
  for (let i = 1; i < parts.length; i += 3)
    out.push({
      version: parts[i] ?? '',
      date: parts[i + 1] ?? '',
      full: (parts[i + 2] ?? '').trim(),
    });
  return out;
}

export const versions = (lang: Lang): Version[] =>
  parseChangelog(readRoot('CHANGELOG.md')).map((v) => ({
    ...v,
    beta: v.version.includes('-'),
    notes: readRoot(`release-notes/${v.version}.${lang}.md`)
      // The notes are plain text for GitHub: a line of its own before a list is its heading.
      .replace(/\r\n?/g, '\n')
      .replace(/^(?!- )(.+)\n(?=- )/gm, '### $1\n')
      .trim(),
  }));
