import {
  ProviderErrorInfo,
  ProviderId,
  type ChatMessage,
  type ConversationDetail,
  type ConversationList,
  type ConversationListInput,
  type ConversationSummary,
  type ConversationUpdate,
  type StoredTurn,
  titleFrom,
} from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import { CoreError } from './errors';
import { transaction, type Db } from './storage/db';
import { searchMessages, toFtsQuery } from './storage/search';

/** Conversations in the trash are deleted for good after this long. */
export const TRASH_DAYS = 30;
/** Drafts nobody touched for this long are dropped at start. */
export const DRAFT_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
/** Most messages sent to a model at once (oldest dropped first); providers cut by context anyway. */
const MAX_HISTORY = 500;

type ConversationRow = {
  id: string;
  title: string;
  updated_at: number;
  pinned: number;
  archived_at: number | null;
  trashed_at: number | null;
  provider: string | null;
  account_id: string | null;
  model: string | null;
  model_name: string | null;
  effort: string | null;
};
type MessageRow = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  model: string | null;
  model_name: string | null;
  provider: string | null;
  state: StoredTurn['state'];
  error: string | null;
};

const SUMMARY = `
  SELECT c.*, (SELECT m.provider FROM messages m
               WHERE m.conversation_id = c.id AND m.role = 'assistant'
               ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS provider
  FROM conversations c`;
const VIEW = {
  active: 'c.trashed_at IS NULL AND c.archived_at IS NULL',
  archived: 'c.trashed_at IS NULL AND c.archived_at IS NOT NULL',
  trash: 'c.trashed_at IS NOT NULL',
} as const;

/** A provider id or error saved by an older or newer app reads as unknown instead of failing. */
const providerOf = (value: string | null) => ProviderId.safeParse(value).data ?? null;
const errorOf = (value: string | null) => {
  try {
    return ProviderErrorInfo.safeParse(JSON.parse(value ?? 'null')).data ?? null;
  } catch {
    return null;
  }
};

const summary = (r: ConversationRow, snippet: string | null = null): ConversationSummary => ({
  id: r.id,
  title: r.title,
  updatedAt: r.updated_at,
  pinned: r.pinned === 1,
  archived: r.archived_at !== null,
  trashedAt: r.trashed_at,
  provider: providerOf(r.provider),
  snippet,
});

/** Pinned first, then the most recently used. Titles and every message are searched. */
export function listConversations(db: Db, input: ConversationListInput): ConversationList {
  const where: string[] = [VIEW[input.view]];
  const params: (string | number)[] = [];
  const snippets = new Map<string, string>();
  if (input.query.trim()) {
    const fts = toFtsQuery(input.query);
    // Most relevant passage per conversation (hits come best first).
    for (const hit of fts ? searchMessages(db, input.query, 500) : [])
      if (!snippets.has(hit.conversationId)) snippets.set(hit.conversationId, hit.snippet);
    const like = `%${input.query.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(`(c.title LIKE ? ESCAPE '\\' OR c.id IN (SELECT value FROM json_each(?)))`);
    params.push(like, JSON.stringify([...snippets.keys()]));
  }
  const filter = where.join(' AND ');
  const total = (
    db.prepare(`SELECT count(*) AS n FROM conversations c WHERE ${filter}`).get(...params) as {
      n: number;
    }
  ).n;
  const rows = db
    .prepare(`${SUMMARY} WHERE ${filter} ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?`)
    .all(...params, input.limit) as ConversationRow[];
  const counts = db
    .prepare(
      `SELECT count(*) FILTER (WHERE ${VIEW.active}) AS active,
              count(*) FILTER (WHERE ${VIEW.archived}) AS archived,
              count(*) FILTER (WHERE ${VIEW.trash}) AS trash
       FROM conversations c`,
    )
    .get() as ConversationList['counts'];
  return { items: rows.map((r) => summary(r, snippets.get(r.id) ?? null)), total, counts };
}

export function getConversation(db: Db, id: string): ConversationDetail {
  const row = db.prepare(`${SUMMARY} WHERE c.id = ?`).get(id) as ConversationRow | undefined;
  if (!row) throw new CoreError('not-found');
  const turns = (
    db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid')
      .all(id) as MessageRow[]
  ).map((m): StoredTurn => ({
    id: m.id,
    role: m.role,
    content: m.content,
    reasoning: m.reasoning,
    model: m.model,
    modelName: m.model_name,
    provider: providerOf(m.provider),
    state: m.state,
    error: errorOf(m.error),
  }));
  const choice =
    row.account_id && row.model && row.model_name
      ? {
          accountId: row.account_id,
          model: row.model,
          modelName: row.model_name,
          effort: row.effort,
        }
      : null;
  return { ...summary(row), choice, turns };
}

const changed = (db: Db, sql: string, ...params: (string | number | null)[]) => {
  if (db.prepare(sql).run(...params).changes === 0) throw new CoreError('not-found');
};

/** Rename, pin, archive. Pinning or renaming does not move a conversation up the list. */
export function updateConversation(db: Db, input: ConversationUpdate, now = Date.now()): void {
  transaction(db, () => {
    if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(input.id))
      throw new CoreError('not-found');
    if (input.title !== undefined)
      db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(input.title, input.id);
    if (input.pinned !== undefined)
      db.prepare('UPDATE conversations SET pinned = ? WHERE id = ?').run(
        input.pinned ? 1 : 0,
        input.id,
      );
    if (input.archived !== undefined)
      db.prepare('UPDATE conversations SET archived_at = ? WHERE id = ?').run(
        input.archived ? now : null,
        input.id,
      );
  });
}

export const trashConversation = (db: Db, id: string, now = Date.now()) =>
  changed(
    db,
    'UPDATE conversations SET trashed_at = ? WHERE id = ? AND trashed_at IS NULL',
    now,
    id,
  );
export const restoreConversation = (db: Db, id: string) =>
  changed(
    db,
    'UPDATE conversations SET trashed_at = NULL WHERE id = ? AND trashed_at IS NOT NULL',
    id,
  );
/** Only from the trash: a conversation is never deleted in one step. */
export const deleteConversation = (db: Db, id: string) =>
  changed(db, 'DELETE FROM conversations WHERE id = ? AND trashed_at IS NOT NULL', id);

/**
 * Start-up housekeeping: empties trash older than TRASH_DAYS, and an answer that was still being
 * written when the app stopped is kept as far as it got, marked stopped.
 */
export function tidyConversations(db: Db, now = Date.now()): void {
  db.prepare('DELETE FROM conversations WHERE trashed_at IS NOT NULL AND trashed_at < ?').run(
    now - TRASH_DAYS * DAY,
  );
  db.prepare("UPDATE messages SET state = 'cancelled' WHERE state = 'streaming'").run();
  db.prepare('DELETE FROM drafts WHERE updated_at < ?').run(now - DRAFT_DAYS * DAY);
}

export function getDraft(db: Db, key: string): string | null {
  return (
    (db.prepare('SELECT text FROM drafts WHERE key = ?').get(key) as { text: string } | undefined)
      ?.text ?? null
  );
}

/** Empty text deletes the draft (sent, or cleared). */
export function saveDraft(db: Db, key: string, text: string, now = Date.now()): void {
  if (!text) db.prepare('DELETE FROM drafts WHERE key = ?').run(key);
  else
    db.prepare(
      'INSERT INTO drafts (key, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at',
    ).run(key, text, now);
}

export type TurnStart = {
  conversationId: string;
  accountId: string;
  provider: string;
  model: string;
  modelName: string;
  effort: string | null;
  text: string | null;
};

/**
 * Saves the user's message (creating the conversation on its first one) or, for a retry, drops the
 * answers after the last user message; then adds an empty answer to fill in. Returns what goes to
 * the model and the id of the answer row.
 */
export function startTurn(
  db: Db,
  input: TurnStart,
  now = Date.now(),
): { answerId: string; history: ChatMessage[] } {
  return transaction(db, () => {
    const row = db
      .prepare('SELECT trashed_at FROM conversations WHERE id = ?')
      .get(input.conversationId) as { trashed_at: number | null } | undefined;
    if (row?.trashed_at != null) throw new CoreError('not-found');
    if (input.text !== null) {
      if (!row)
        db.prepare(
          'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
        ).run(input.conversationId, titleFrom(input.text), now, now);
      db.prepare(
        "INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
      ).run(randomUUID(), input.conversationId, input.text, now);
    } else {
      const last = db
        .prepare(
          "SELECT created_at, rowid FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .get(input.conversationId) as { created_at: number; rowid: number } | undefined;
      if (!last) throw new CoreError('not-found');
      db.prepare(
        "DELETE FROM messages WHERE conversation_id = ? AND role = 'assistant' AND (created_at > ? OR (created_at = ? AND rowid > ?))",
      ).run(input.conversationId, last.created_at, last.created_at, last.rowid);
    }
    db.prepare(
      'UPDATE conversations SET updated_at = ?, account_id = ?, model = ?, model_name = ?, effort = ? WHERE id = ?',
    ).run(now, input.accountId, input.model, input.modelName, input.effort, input.conversationId);

    const history = (
      db
        .prepare(
          `SELECT role, content FROM messages WHERE conversation_id = ?
           AND content <> '' AND (role = 'user' OR state <> 'error')
           ORDER BY created_at DESC, rowid DESC LIMIT ?`,
        )
        .all(input.conversationId, MAX_HISTORY) as ChatMessage[]
    ).reverse();

    const answerId = randomUUID();
    db.prepare(
      `INSERT INTO messages (id, conversation_id, role, content, model, model_name, provider, state, created_at)
       VALUES (?, ?, 'assistant', '', ?, ?, ?, 'streaming', ?)`,
    ).run(answerId, input.conversationId, input.model, input.modelName, input.provider, now);
    return { answerId, history };
  });
}

/** Saves a finished answer (also stopped or failed ones). A deleted conversation is ignored. */
export function finishTurn(
  db: Db,
  answerId: string,
  answer: {
    content: string;
    reasoning: string;
    state: Exclude<StoredTurn['state'], 'streaming'>;
    error: ProviderErrorInfo | null;
  },
): void {
  db.prepare(
    'UPDATE messages SET content = ?, reasoning = ?, state = ?, error = ? WHERE id = ?',
  ).run(
    answer.content,
    answer.reasoning,
    answer.state,
    answer.error ? JSON.stringify(answer.error) : null,
    answerId,
  );
}
