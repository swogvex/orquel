import type { ExportFormat, ExportLabels, ExportResult } from '@orquel/ipc-contract';
import { CoreError } from './errors';
import { allMessages, pathTo } from './conversations';
import type { Db } from './storage/db';

type Row = { id: string; title: string; created_at: number; head_id: string | null };

const EXT: Record<ExportFormat, string> = { markdown: 'md', json: 'json', html: 'html' };
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A Windows-safe file name from a title: no reserved characters or names, at most 80 chars. */
export function fileNameFor(title: string, format: ExportFormat): string {
  let base = Array.from(title, (c) => (c.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(c) ? ' ' : c))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, '');
  if (!base) base = 'conversation';
  if (WINDOWS_RESERVED.test(base)) base += '_';
  return `${base}.${EXT[format]}`;
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

const ENGLISH: ExportLabels = {
  lang: 'en',
  you: 'you',
  model: 'model',
  empty: '(empty)',
  stopped: 'stopped',
  cutShort: "cut short: the answer reached the model's length limit",
  failed: 'failed',
};

/**
 * One conversation as a file. Markdown and HTML hold the branch on screen; JSON holds every message
 * of every branch, with the links between them. HTML is self-contained: no scripts, no external
 * files, every text escaped.
 */
export function exportConversation(
  db: Db,
  id: string,
  format: ExportFormat,
  labels: ExportLabels = ENGLISH,
): ExportResult {
  const NOTE: Record<string, string> = {
    cancelled: labels.stopped,
    max_tokens: labels.cutShort,
    error: labels.failed,
  };
  const row = db
    .prepare('SELECT id, title, created_at, head_id FROM conversations WHERE id = ?')
    .get(id) as Row | undefined;
  if (!row) throw new CoreError('not-found');
  const all = allMessages(db, id);
  const path = pathTo(all, row.head_id);
  const who = (m: (typeof all)[number]) =>
    m.role === 'user' ? labels.you : (m.model_name ?? m.model ?? labels.model);
  const filename = fileNameFor(row.title, format);

  if (format === 'json') {
    const content = JSON.stringify(
      {
        format: 'orquel.conversation',
        version: 1,
        exportedAt: new Date().toISOString(),
        conversation: {
          id: row.id,
          title: row.title,
          createdAt: new Date(row.created_at).toISOString(),
          headId: row.head_id,
        },
        messages: all.map((m) => ({
          id: m.id,
          parentId: m.parent_id,
          role: m.role,
          content: m.content,
          reasoning: m.reasoning || undefined,
          model: m.model ?? undefined,
          provider: m.provider ?? undefined,
          state: m.state,
          createdAt: new Date(m.created_at).toISOString(),
        })),
      },
      null,
      2,
    );
    return { filename, content };
  }

  if (format === 'markdown') {
    const parts = [`# ${row.title}`, ''];
    for (const m of path) {
      parts.push(`**${who(m)}**`, '', m.content || `_${labels.empty}_`, '');
      const note = NOTE[m.state];
      if (note) parts.push(`_${note}_`, '');
    }
    return { filename, content: parts.join('\n') };
  }

  const turns = path
    .map((m) => {
      const note = NOTE[m.state];
      return `<article class="${m.role}"><p class="who">${escapeHtml(who(m))}</p><div class="text">${escapeHtml(m.content)}</div>${note ? `<p class="note">${escapeHtml(note)}</p>` : ''}</article>`;
    })
    .join('\n');
  const content = `<!doctype html>
<html lang="${labels.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(row.title)}</title>
<style>
:root { color-scheme: light dark; --bg: #f4f3ef; --ink: #141516; --mute: #5e6066; --panel: #ffffff; --line: #8a877f; }
@media (prefers-color-scheme: dark) { :root { --bg: #0b0c0d; --ink: #e8e6e1; --mute: #8d8f94; --panel: #131416; --line: #63666c; } }
body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.6 ui-monospace, 'Cascadia Mono', Consolas, monospace; }
main { max-width: 880px; margin: 0 auto; padding: 36px 24px; }
h1 { font-size: 22px; margin: 0 0 24px; }
article { margin: 0 0 24px; }
.who { margin: 0 0 8px; color: var(--mute); font-size: 11px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.user .text { padding: 12px 16px; border-left: 2px solid var(--line); background: var(--panel); }
.note { margin: 8px 0 0; color: var(--mute); font-size: 11px; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(row.title)}</h1>
${turns}
</main>
</body>
</html>
`;
  return { filename, content };
}
