import { versions } from './changelog';
import { content, href, SITE_URL, type Lang } from './site';

const xml = (s: string) =>
  s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c);

export function feed(lang: Lang) {
  const { changelog: t } = content[lang];
  const page = `${SITE_URL}${href(lang, '/changelog')}`;
  const items = versions(lang).map(
    (v) => `<item>
<title>orquel ${xml(v.version)}</title>
<link>${page}#v${xml(v.version)}</link>
<guid>${page}#v${xml(v.version)}</guid>
<pubDate>${new Date(v.date).toUTCString()}</pubDate>
<description>${xml(v.notes.replace(/^### /gm, ''))}</description>
</item>`,
  );
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>orquel · ${xml(t.title)}</title>
<link>${page}</link>
<description>${xml(t.description)}</description>
<language>${lang}</language>
${items.join('\n')}
</channel></rss>
`,
    { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } },
  );
}
