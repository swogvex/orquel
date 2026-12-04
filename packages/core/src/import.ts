import { titleFrom, type ImportPreview, type ImportResult } from '@orquel/ipc-contract';
import { unzipSync } from 'fflate';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { CoreError } from './errors';
import { logActivity } from './log/activity';
import { transaction, type Db } from './storage/db';

export type ImportSource = 'chatgpt' | 'claude';
type ImportedMessage = {
  sourceId: string;
  parentSourceId: string | null;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  model: string | null;
  modelName: string | null;
  provider: string | null;
  createdAt: number;
};
export type ImportedConversation = {
  source: ImportSource;
  sourceId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** The message shown last (the branch on screen ends there). */
  headSourceId: string | null;
  messages: ImportedMessage[];
};

/** One export file (zip or json) at most this big; a zip entry, once unzipped, too. */
export const MAX_IMPORT_BYTES = 1024 * 1024 * 1024;
/** Claude's export marks the first message's parent with this id. */
const CLAUDE_ROOT = '00000000-0000-4000-8000-000000000000';
const CONVERSATIONS_JSON = /(^|\/)conversations(-\d+)?\.json$/i;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown) =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
/** Seconds (ChatGPT) or ISO text (Claude) to ms; `fallback` when missing or not a date. */
const time = (v: unknown, fallback: number) => {
  const ms = typeof v === 'number' ? v * 1000 : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? Math.round(ms) : fallback;
};

/** `id` itself if kept, else its nearest kept ancestor (dropped messages are skipped over). */
function nearestKept(
  id: string | null,
  kept: Map<string, ImportedMessage>,
  parents: Map<string, string | null>,
): string | null {
  const seen = new Set<string>();
  let at = id;
  while (at && !kept.has(at) && !seen.has(at)) {
    seen.add(at);
    at = parents.get(at) ?? null;
  }
  return at && kept.has(at) ? at : null;
}

/**
 * Kept messages point at their nearest kept ancestor: system prompts, tools, hidden and empty
 * messages are skipped over, so every branch stays connected. Oldest first.
 */
const relink = (kept: Map<string, ImportedMessage>, parents: Map<string, string | null>) =>
  [...kept.values()]
    .map((m) => ({ ...m, parentSourceId: nearestKept(m.parentSourceId, kept, parents) }))
    .sort((a, b) => a.createdAt - b.createdAt);

/** The official ChatGPT export: a tree of nodes (`mapping`) with the shown branch at `current_node`. */
export function fromChatGpt(raw: unknown): ImportedConversation[] {
  if (!Array.isArray(raw)) return [];
  const out: ImportedConversation[] = [];
  for (const item of raw) {
    const c = obj(item);
    const mapping = obj(c['mapping']);
    const sourceId = str(c['conversation_id']) || str(c['id']);
    if (!sourceId) continue;
    const created = time(c['create_time'], Date.now());
    const kept = new Map<string, ImportedMessage>();
    const parents = new Map<string, string | null>();
    for (const [id, value] of Object.entries(mapping)) {
      const node = obj(value);
      parents.set(id, str(node['parent']) || null);
      const m = obj(node['message']);
      const role = str(obj(m['author'])['role']);
      const meta = obj(m['metadata']);
      const content = obj(m['content']);
      const type = str(content['content_type']);
      // Your messages and the answers you saw; not system prompts, tool calls or hidden context.
      if (role !== 'user' && role !== 'assistant') continue;
      if (str(m['recipient']) && str(m['recipient']) !== 'all') continue;
      if (meta['is_visually_hidden_from_conversation'] === true) continue;
      if (type !== 'text' && type !== 'multimodal_text') continue;
      const parts = Array.isArray(content['parts']) ? content['parts'] : [];
      const text = parts
        .filter((p): p is string => typeof p === 'string')
        .join('\n')
        .trim();
      if (!text) continue;
      const slug = str(meta['model_slug']) || null;
      kept.set(id, {
        sourceId: id,
        parentSourceId: str(node['parent']) || null,
        role,
        content: text,
        reasoning: '',
        model: role === 'assistant' ? slug : null,
        modelName: role === 'assistant' ? slug : null,
        provider: role === 'assistant' ? 'openai' : null,
        createdAt: time(m['create_time'], created),
      });
    }
    if (!kept.size) continue;
    const messages = relink(kept, parents);
    const headSourceId = nearestKept(str(c['current_node']) || null, kept, parents);
    out.push({
      source: 'chatgpt',
      sourceId,
      title:
        str(c['title']).trim() || titleFrom(messages.find((m) => m.role === 'user')?.content ?? ''),
      createdAt: created,
      updatedAt: time(c['update_time'], created),
      headSourceId: headSourceId ?? messages.at(-1)?.sourceId ?? null,
      messages,
    });
  }
  return out;
}

/** The claude.ai export: messages with `parent_message_uuid`; text and thinking in `content` blocks. */
export function fromClaude(raw: unknown): ImportedConversation[] {
  if (!Array.isArray(raw)) return [];
  const out: ImportedConversation[] = [];
  for (const item of raw) {
    const c = obj(item);
    const sourceId = str(c['uuid']);
    if (!sourceId) continue;
    const created = time(c['created_at'], Date.now());
    const kept = new Map<string, ImportedMessage>();
    const parents = new Map<string, string | null>();
    const list = Array.isArray(c['chat_messages']) ? c['chat_messages'] : [];
    for (const [index, value] of list.entries()) {
      const m = obj(value);
      const id = str(m['uuid']) || `${sourceId}#${index}`;
      const parentRaw = str(m['parent_message_uuid']);
      const parent = parentRaw && parentRaw !== CLAUDE_ROOT ? parentRaw : null;
      parents.set(id, parent);
      const sender = str(m['sender']);
      if (sender !== 'human' && sender !== 'assistant') continue;
      const blocks = Array.isArray(m['content']) ? m['content'].map(obj) : [];
      const text =
        blocks
          .filter((b) => b['type'] === 'text')
          .map((b) => str(b['text']))
          .join('\n\n')
          .trim() || str(m['text']).trim();
      const reasoning = blocks
        .filter((b) => b['type'] === 'thinking')
        .map((b) => str(b['thinking']))
        .join('\n\n')
        .trim();
      if (!text && !reasoning) continue;
      const assistant = sender === 'assistant';
      kept.set(id, {
        sourceId: id,
        parentSourceId: parent,
        role: assistant ? 'assistant' : 'user',
        content: text,
        reasoning,
        model: null,
        modelName: assistant ? 'claude' : null,
        provider: assistant ? 'anthropic' : null,
        createdAt: time(m['created_at'], created),
      });
    }
    if (!kept.size) continue;
    const messages = relink(kept, parents);
    out.push({
      source: 'claude',
      sourceId,
      title:
        str(c['name']).trim() || titleFrom(messages.find((m) => m.role === 'user')?.content ?? ''),
      createdAt: created,
      updatedAt: time(c['updated_at'], created),
      // The export does not say which branch was on screen: the newest message is.
      headSourceId: messages.at(-1)?.sourceId ?? null,
      messages,
    });
  }
  return out;
}

/** The `conversations*.json` texts in the chosen files: zips (nested zips too) or plain JSON. */
export function readExportFiles(paths: string[]): string[] {
  const texts: string[] = [];
  const fromZip = (bytes: Uint8Array, depth: number) => {
    let total = 0;
    const entries = unzipSync(bytes, {
      // Only what is needed is inflated; anything else (images, html, other parts) is skipped.
      filter: (f) => {
        const wanted = CONVERSATIONS_JSON.test(f.name) || (depth === 0 && /\.zip$/i.test(f.name));
        if (
          wanted &&
          (f.originalSize > MAX_IMPORT_BYTES || (total += f.originalSize) > MAX_IMPORT_BYTES)
        )
          throw new CoreError('too-big');
        return wanted;
      },
    });
    for (const [name, data] of Object.entries(entries)) {
      if (/\.zip$/i.test(name)) fromZip(data, depth + 1);
      else texts.push(new TextDecoder().decode(data));
    }
  };
  for (const path of paths) {
    if (statSync(path).size > MAX_IMPORT_BYTES) throw new CoreError('too-big');
    const bytes = readFileSync(path);
    if (/\.json$/i.test(path)) texts.push(bytes.toString('utf8'));
    else fromZip(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0);
  }
  return texts;
}

/** Every conversation in the files, whichever service they come from (told apart by their shape). */
export function parseExports(texts: string[]): ImportedConversation[] {
  const out: ImportedConversation[] = [];
  for (const text of texts) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new CoreError('bad-export');
    }
    const first = obj(Array.isArray(raw) ? raw[0] : undefined);
    // Loops, not push(...list): an export can hold hundreds of thousands of conversations, more
    // arguments than a call can take.
    if ('mapping' in first) for (const c of fromChatGpt(raw)) out.push(c);
    else if ('chat_messages' in first) for (const c of fromClaude(raw)) out.push(c);
    else if (Array.isArray(raw) && raw.length === 0) continue;
    else throw new CoreError('bad-export');
  }
  return out;
}

const isKnown = (db: Db, c: ImportedConversation) =>
  db
    .prepare('SELECT 1 FROM conversations WHERE source = ? AND source_id = ?')
    .get(c.source, c.sourceId) !== undefined;

export function previewImport(
  db: Db,
  conversations: ImportedConversation[],
): Omit<ImportPreview, 'id'> {
  const fresh = conversations.filter((c) => !isKnown(db, c));
  const times = fresh.flatMap((c) => [c.createdAt, c.updatedAt]);
  return {
    sources: [...new Set(conversations.map((c) => c.source))],
    conversations: fresh.length,
    messages: fresh.reduce((n, c) => n + c.messages.length, 0),
    alreadyHere: conversations.length - fresh.length,
    from: times.length ? times.reduce((a, b) => Math.min(a, b)) : null,
    to: times.length ? times.reduce((a, b) => Math.max(a, b)) : null,
  };
}

/** Adds what is not here yet, in one transaction: all of it or nothing. */
export function runImport(db: Db, conversations: ImportedConversation[]): ImportResult {
  return transaction(db, () => {
    let imported = 0;
    let skipped = 0;
    for (const c of conversations) {
      if (isKnown(db, c)) {
        skipped++;
        continue;
      }
      const id = randomUUID();
      const ids = new Map(c.messages.map((m) => [m.sourceId, randomUUID()]));
      db.prepare(
        'INSERT INTO conversations (id, title, created_at, updated_at, source, source_id, head_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        c.title.slice(0, 200) || 'imported conversation',
        c.createdAt,
        c.updatedAt,
        c.source,
        c.sourceId,
        c.headSourceId ? (ids.get(c.headSourceId) ?? null) : null,
      );
      const insert = db.prepare(
        `INSERT INTO messages (id, conversation_id, parent_id, role, content, reasoning, model, model_name, provider, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', ?)`,
      );
      for (const m of c.messages)
        insert.run(
          ids.get(m.sourceId) ?? randomUUID(),
          id,
          m.parentSourceId ? (ids.get(m.parentSourceId) ?? null) : null,
          m.role,
          m.content,
          m.reasoning,
          m.model,
          m.modelName,
          m.provider,
          m.createdAt,
        );
      imported++;
    }
    if (imported)
      logActivity(db, {
        kind: 'conversations.imported',
        actor: 'user',
        summary: `Imported ${imported} conversations`,
      });
    return { imported, skipped };
  });
}
