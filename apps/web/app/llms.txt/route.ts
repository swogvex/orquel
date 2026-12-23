import { docPath, DOCS, PROSE, readPage } from '../../lib/pages';
import { content, SITE_URL } from '../../lib/site';

export const dynamic = 'force-static';

/** An index of the site for AI assistants (llmstxt.org). */
export function GET() {
  const line = (path: string) => {
    const { title, description } = readPage('en', path);
    return `- [${title}](${SITE_URL}${path}): ${description}`;
  };
  return new Response(
    `# Orquel

> ${content.en.meta.description}

## Docs
${DOCS.map((p) => line(docPath(p))).join('\n')}

## More
${PROSE.map((p) => line(`/${p}`)).join('\n')}
- [changelog](${SITE_URL}/changelog): ${content.en.changelog.description}
`,
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );
}
