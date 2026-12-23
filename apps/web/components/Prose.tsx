import Link from 'next/link';
import { markdown } from '@orquel/ui/markdown';
import { resolveLink, slugify } from '../lib/pages';
import { content, href, type Lang } from '../lib/site';
import { CopyButton } from './CopyButton';

/** Markdown from this repository, with links inside the site, anchors and code to copy. */
export function Prose({
  lang,
  source,
  anchors = true,
}: {
  lang: Lang;
  source: string;
  anchors?: boolean;
}) {
  return (
    <div className="prose">
      {markdown(source, {
        link: (url, children, key) => {
          const to = resolveLink(url);
          return to.startsWith('/') ? (
            <Link key={key} href={href(lang, to)}>
              {children}
            </Link>
          ) : (
            <a key={key} href={to}>
              {children}
            </a>
          );
        },
        code: (text, key) => (
          <div key={key} className="code">
            <pre tabIndex={0}>
              <code>{text}</code>
            </pre>
            <CopyButton text={text} words={content[lang].copy} />
          </div>
        ),
        heading: (level, text, children, key) => {
          const Tag = `h${level}` as 'h2';
          const id = slugify(text);
          return (
            <Tag key={key} id={anchors ? id : undefined}>
              {children}
              {anchors && (
                <a className="anchor" href={`#${id}`} aria-hidden="true" tabIndex={-1}>
                  #
                </a>
              )}
            </Tag>
          );
        },
      })}
    </div>
  );
}
