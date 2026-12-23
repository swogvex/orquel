import { createContext, memo, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyButton } from './CopyButton';

/**
 * A basic Markdown reader for answers and artifacts: headings, paragraphs, lists, quotes, code,
 * tables, rules, bold, italic and inline code. It builds React elements only (never HTML from the
 * text), so nothing in it can run. Links always show their address, and open only where `onLink`
 * takes them; images show their alt text (there is no network for them).
 */
export const Markdown = memo(function Markdown({
  source,
  onLink,
}: {
  source: string;
  onLink?: ((url: string) => void) | undefined;
}) {
  return (
    <LinkContext value={onLink}>{blocks(source.replace(/\r\n?/g, '\n').split('\n'))}</LinkContext>
  );
});

const LinkContext = createContext<((url: string) => void) | undefined>(undefined);

/** A web address the reader can open, as text where nothing opens it. */
function Link({ url, children }: { url: string; children: ReactNode }) {
  const open = useContext(LinkContext);
  if (!open || !/^https?:\/\//i.test(url)) return <span className="md-link">{children}</span>;
  return (
    <a
      className="md-link"
      href={url}
      title={url}
      onClick={(e) => {
        e.preventDefault();
        open(url);
      }}
    >
      {children}
    </a>
  );
}

function Code({ text }: { text: string }) {
  const { t } = useTranslation();
  return (
    <div className="md-code-box">
      <pre className="md-code" tabIndex={0}>
        <code>{text}</code>
      </pre>
      <CopyButton text={text} label={t('copy.code')} />
    </div>
  );
}

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const FENCE = /^([ \t]{0,3})(`{3,}|~{3,})(.*)$/;
const BULLET = /^([ \t]{0,3})([-*+])[ \t]+(.*)$/;
const NUMBER = /^([ \t]{0,3})(\d{1,9})[.)][ \t]+(.*)$/;
const QUOTE = /^[ \t]{0,3}>[ \t]?(.*)$/;
const RULE = /^[ \t]{0,3}([-*_])([ \t]*\1){2,}[ \t]*$/;
const ROW = /^[ \t]*\|.*\|[ \t]*$/;
const DIVIDER = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/;

function blocks(lines: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  const key = () => out.length;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const close = fence[2] ?? '```';
      const code: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith(close))
        code.push(dedent(lines[i++] ?? '', fence[1]?.length ?? 0));
      i++;
      out.push(<Code key={key()} text={code.join('\n')} />);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const Tag = `h${heading[1]?.length ?? 1}` as 'h1';
      out.push(<Tag key={key()}>{inline(heading[2] ?? '')}</Tag>);
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push(<hr key={key()} />);
      i++;
      continue;
    }
    if (ROW.test(line) && DIVIDER.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && ROW.test(lines[i] ?? '')) rows.push(cells(lines[i++] ?? ''));
      out.push(
        <div key={key()} className="md-table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {head.map((c, n) => (
                  <th key={n}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n}>
                  {head.map((_, m) => (
                    <td key={m}>{inline(r[m] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? ''))
        quoted.push(QUOTE.exec(lines[i++] ?? '')?.[1] ?? '');
      out.push(<blockquote key={key()}>{blocks(quoted)}</blockquote>);
      continue;
    }
    const list = BULLET.test(line) ? BULLET : NUMBER.test(line) ? NUMBER : null;
    if (list) {
      // What is indented under an item belongs to it: more text, a list of its own, code.
      const first = list.exec(line);
      const margin = (first?.[1]?.length ?? 0) + 2;
      const items: string[][] = [];
      while (i < lines.length) {
        const l = lines[i] ?? '';
        const item = list.exec(l);
        const next = lines.slice(i).find((x) => x.trim()) ?? '';
        if (item && indent(l) < margin) items.push([item[3] ?? '']);
        else if (l.trim() ? indent(l) >= margin : indent(next) >= margin || list.test(next))
          items.at(-1)?.push(l);
        else break;
        i++;
      }
      const children = items.map((item, n) => <li key={n}>{listItem(item)}</li>);
      out.push(
        list === BULLET ? (
          <ul key={key()}>{children}</ul>
        ) : (
          <ol key={key()} start={Number(first?.[2])}>
            {children}
          </ol>
        ),
      );
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i] ?? '';
      if (!l.trim() || HEADING.test(l) || FENCE.test(l) || QUOTE.test(l) || RULE.test(l)) break;
      if (para.length && (BULLET.test(l) || NUMBER.test(l))) break;
      para.push(l.trim());
      i++;
    }
    out.push(<p key={key()}>{inline(para.join('\n'))}</p>);
  }
  return out;
}

const indent = (line: string) => line.length - line.trimStart().length;
const dedent = (line: string, by: number) => line.slice(Math.min(by, indent(line)));

/** The item's own text, then whatever is nested in it. */
function listItem([text = '', ...rest]: string[]): ReactNode {
  const under = rest.filter((l) => l.trim()).map(indent);
  const by = under.length ? Math.min(...under) : 0;
  const lines = rest.map((l) => dedent(l, by));
  const at = lines.findIndex(
    (l) => !l.trim() || [BULLET, NUMBER, FENCE, QUOTE, HEADING, ROW].some((r) => r.test(l)),
  );
  const own = at < 0 ? lines : lines.slice(0, at);
  return (
    <>
      {inline([text, ...own.map((l) => l.trim())].join('\n'))}
      {at >= 0 && blocks(lines.slice(at))}
    </>
  );
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

/** `code`, **bold**, *italic* / _italic_, ![alt](address), [text](address) and bare addresses. */
const INLINE =
  /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\b_([^_\s][^_]*)_\b|!\[([^\]]*)\]\(([^)\s]*)[^)]*\)|\[([^\]]+)\]\(([^)\s]*)[^)]*\)|\b(https?:\/\/[^\s<>"'`*|]*[^\s<>"'`*|.,;:!?)\]])/gi;

export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const k = out.length;
    if (m[1] !== undefined) out.push(<code key={k}>{m[1]}</code>);
    else if (m[2] !== undefined || m[3] !== undefined)
      out.push(<strong key={k}>{inline(m[2] ?? m[3] ?? '')}</strong>);
    else if (m[4] !== undefined || m[5] !== undefined)
      out.push(<em key={k}>{inline(m[4] ?? m[5] ?? '')}</em>);
    else if (m[6] !== undefined)
      out.push(
        <span key={k} className="md-image mute">
          [{m[6] || m[7]}]
        </span>,
      );
    else if (m[10] !== undefined)
      out.push(
        <Link key={k} url={m[10]}>
          {m[10]}
        </Link>,
      );
    else
      out.push(
        <Link key={k} url={m[9] ?? ''}>
          {/* Its own text is never a link again: an address in it could name another site. */}
          {m[8]?.replace(/[*`]/g, '')}
          {m[9] && m[9] !== m[8] && <span className="mute"> ({m[9]})</span>}
        </Link>,
      );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
