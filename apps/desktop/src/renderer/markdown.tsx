import type { ReactNode } from 'react';

/**
 * A basic Markdown reader for artifacts: headings, paragraphs, lists, quotes, code, tables, rules,
 * bold, italic and inline code. It builds React elements only (never HTML from the text), so nothing
 * in it can run. Links show their text and address without opening; images show their alt text
 * (there is no network for them).
 * shortcut: one list level and no HTML blocks; upgrade if models' Markdown needs nesting.
 */
export function Markdown({ source }: { source: string }) {
  return <>{blocks(source.replace(/\r\n?/g, '\n').split('\n'))}</>;
}

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const BULLET = /^[ \t]{0,3}[-*+][ \t]+(.*)$/;
const NUMBER = /^[ \t]{0,3}\d{1,9}[.)][ \t]+(.*)$/;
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
      const close = fence[1] ?? '```';
      const code: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? '').startsWith(close)) code.push(lines[i++] ?? '');
      i++;
      out.push(
        <pre key={key()} className="md-code" tabIndex={0}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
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
      const items: string[] = [];
      while (i < lines.length) {
        const item = list.exec(lines[i] ?? '');
        if (item) items.push(item[1] ?? '');
        else if (/^[ \t]{2,}\S/.test(lines[i] ?? '') && items.length)
          items[items.length - 1] += ` ${(lines[i] ?? '').trim()}`;
        else break;
        i++;
      }
      const Tag = list === BULLET ? 'ul' : 'ol';
      out.push(
        <Tag key={key()}>
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </Tag>,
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
    out.push(<p key={key()}>{inline(para.join(' '))}</p>);
  }
  return out;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

/** `code`, **bold**, *italic* / _italic_, [text](address) and ![alt](address), in that order. */
const INLINE =
  /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\b_([^_\s][^_]*)_\b|!\[([^\]]*)\]\(([^)\s]*)[^)]*\)|\[([^\]]+)\]\(([^)\s]*)[^)]*\)/g;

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
    else
      out.push(
        <span key={k} className="md-link">
          {inline(m[8] ?? '')}
          {m[9] && m[9] !== m[8] && <span className="mute"> ({m[9]})</span>}
        </span>,
      );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
