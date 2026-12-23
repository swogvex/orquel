import {
  AnswerContext,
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
  ToolStep,
} from '@orquel/ipc-contract';
import { z } from 'zod';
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
  head_id: string | null;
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
  parent_id: string | null;
  created_at: number;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  model: string | null;
  model_name: string | null;
  provider: string | null;
  state: StoredTurn['state'];
  error: string | null;
  /** Missing in rows read through older schemas (tests). */
  steps?: string | null;
  context?: string | null;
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
/** Stored steps, or none when the row has none or they no longer read (never breaks the chat). */
const stepsOf = (value: string | null | undefined): ToolStep[] => {
  try {
    return (
      z
        .array(ToolStep)
        .max(500)
        .safeParse(JSON.parse(value ?? '[]')).data ?? []
    );
  } catch {
    return [];
  }
};
const contextOf = (value: string | null | undefined) => {
  try {
    return AnswerContext.safeParse(JSON.parse(value ?? 'null')).data ?? null;
  } catch {
    return null;
  }
};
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
    // The page first, then its providers: looking those up for every conversation is what takes long.
    .prepare(
      `${SUMMARY} WHERE c.id IN (
         SELECT c.id FROM conversations c WHERE ${filter}
         ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?)
       ORDER BY c.pinned DESC, c.updated_at DESC`,
    )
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

/** Every message of a conversation, oldest first (all branches). */
export function allMessages(db: Db, conversationId: string): MessageRow[] {
  return db
    .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid')
    .all(conversationId) as MessageRow[];
}

/** The branch on screen: from the first message to `head`, following each message's parent. */
export function pathTo(messages: MessageRow[], head: string | null): MessageRow[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const path: MessageRow[] = [];
  const seen = new Set<string>();
  for (let m = head ? byId.get(head) : undefined; m && !seen.has(m.id);) {
    seen.add(m.id);
    path.push(m);
    m = m.parent_id ? byId.get(m.parent_id) : undefined;
  }
  return path.reverse();
}

const toTurn = (m: MessageRow, all: MessageRow[], undoable: Set<string>): StoredTurn => {
  const siblings =
    m.role === 'user'
      ? all.filter((x) => x.role === 'user' && x.parent_id === m.parent_id).map((x) => x.id)
      : [];
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    reasoning: m.reasoning,
    model: m.model,
    modelName: m.model_name,
    provider: providerOf(m.provider),
    state: m.state,
    error: errorOf(m.error),
    branches: siblings.length > 1 ? siblings : [],
    steps: stepsOf(m.steps),
    undoable: undoable.has(m.id),
    context: contextOf(m.context),
  };
};

export function getConversation(db: Db, id: string): ConversationDetail {
  const row = db.prepare(`${SUMMARY} WHERE c.id = ?`).get(id) as ConversationRow | undefined;
  if (!row) throw new CoreError('not-found');
  const all = allMessages(db, id);
  // Answers whose file changes still have their originals kept.
  const undoable = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT s.run_id AS id FROM snapshots s
             JOIN messages m ON m.id = s.run_id WHERE m.conversation_id = ?`,
        )
        .all(id) as { id: string }[]
    ).map((r) => r.id),
  );
  const turns = pathTo(all, row.head_id).map((m) => toTurn(m, all, undoable));
  const choice =
    row.account_id && row.model && row.model_name
      ? {
          accountId: row.account_id,
          model: row.model,
          modelName: row.model_name,
          effort: row.effort,
        }
      : null;
  const { project_id: projectId, browser } = db
    .prepare('SELECT project_id, browser FROM conversations WHERE id = ?')
    .get(id) as { project_id: string | null; browser: number };
  return { ...summary(row), choice, turns, projectId, browser: browser === 1 };
}

/** Lets the conversation's model open and use web pages (browser tools), or stops it. */
export function setConversationBrowser(db: Db, id: string, browser: boolean): void {
  const changed = db
    .prepare('UPDATE conversations SET browser = ? WHERE id = ?')
    .run(browser ? 1 : 0, id).changes;
  if (!changed) throw new CoreError('not-found');
}

/** Lets the conversation's model work in a project folder (with file tools), or stops it. */
export function setConversationProject(db: Db, id: string, projectId: string | null): void {
  if (projectId && !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId))
    throw new CoreError('not-found');
  const changed = db
    .prepare('UPDATE conversations SET project_id = ? WHERE id = ?')
    .run(projectId, id).changes;
  if (!changed) throw new CoreError('not-found');
}

/** Shows another version of a message: the branch continues with its newest messages. */
export function switchBranch(db: Db, conversationId: string, messageId: string): void {
  const all = allMessages(db, conversationId);
  let leaf = all.find((m) => m.id === messageId);
  if (!leaf) throw new CoreError('not-found');
  for (;;) {
    const id: string = leaf.id;
    const children = all.filter((m) => m.parent_id === id);
    const newest = children.at(-1);
    if (!newest) break;
    leaf = newest;
  }
  db.prepare('UPDATE conversations SET head_id = ? WHERE id = ?').run(leaf.id, conversationId);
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
  editOf?: string | null | undefined;
};

/**
 * Saves the user's message (creating the conversation on its first one; beside an earlier message
 * when it edits one) or, for a retry, drops the answer on screen; then adds an empty answer to fill
 * in. Returns what goes to the model (the branch on screen) and the id of the answer row.
 */
export function startTurn(
  db: Db,
  input: TurnStart,
  now = Date.now(),
): { answerId: string; history: ChatMessage[] } {
  return transaction(db, () => {
    const row = db
      .prepare('SELECT trashed_at, head_id FROM conversations WHERE id = ?')
      .get(input.conversationId) as
      { trashed_at: number | null; head_id: string | null } | undefined;
    if (row?.trashed_at != null) throw new CoreError('not-found');
    const all = row ? allMessages(db, input.conversationId) : [];
    const find = (id: string | null | undefined) => all.find((m) => m.id === id);
    let userId: string;
    if (input.text !== null) {
      if (!row)
        db.prepare(
          'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
        ).run(input.conversationId, titleFrom(input.text), now, now);
      let parent = row?.head_id ?? null;
      if (input.editOf) {
        const edited = find(input.editOf);
        if (!edited || edited.role !== 'user') throw new CoreError('not-found');
        parent = edited.parent_id;
      }
      userId = randomUUID();
      db.prepare(
        "INSERT INTO messages (id, conversation_id, parent_id, role, content, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
      ).run(userId, input.conversationId, parent, input.text, now);
    } else {
      // Retry: the answer on screen goes (it is the newest message of its branch).
      const head = find(row?.head_id);
      if (!head) throw new CoreError('not-found');
      if (head.role === 'assistant') {
        if (!all.some((m) => m.parent_id === head.id))
          db.prepare('DELETE FROM messages WHERE id = ?').run(head.id);
        if (!head.parent_id) throw new CoreError('not-found');
        userId = head.parent_id;
      } else userId = head.id;
    }
    const answerId = randomUUID();
    db.prepare(
      `INSERT INTO messages (id, conversation_id, parent_id, role, content, model, model_name, provider, state, created_at)
       VALUES (?, ?, ?, 'assistant', '', ?, ?, ?, 'streaming', ?)`,
    ).run(
      answerId,
      input.conversationId,
      userId,
      input.model,
      input.modelName,
      input.provider,
      now,
    );
    db.prepare(
      'UPDATE conversations SET updated_at = ?, head_id = ?, account_id = ?, model = ?, model_name = ?, effort = ? WHERE id = ?',
    ).run(
      now,
      answerId,
      input.accountId,
      input.model,
      input.modelName,
      input.effort,
      input.conversationId,
    );

    const history = pathTo(allMessages(db, input.conversationId), userId)
      .filter((m) => m.content !== '' && (m.role === 'user' || m.state !== 'error'))
      .slice(-MAX_HISTORY)
      .map((m) => ({ role: m.role, content: m.content }));
    return { answerId, history };
  });
}

export type Answer = {
  content: string;
  reasoning: string;
  state: Exclude<StoredTurn['state'], 'streaming'>;
  error: ProviderErrorInfo | null;
  steps?: ToolStep[];
  context?: AnswerContext | null;
};

/** What a compare column asked, of which model: enough to save it as a turn. */
export type ComparedTurn = {
  text: string;
  accountId: string;
  provider: string;
  model: string;
  modelName: string;
  effort: string | null;
};

/** The branch on screen of a conversation, as the model sees it (none for a new or trashed one). */
export function compareHistory(db: Db, conversationId: string | null): ChatMessage[] {
  if (!conversationId) return [];
  const row = db
    .prepare('SELECT head_id, trashed_at FROM conversations WHERE id = ?')
    .get(conversationId) as { head_id: string | null; trashed_at: number | null } | undefined;
  if (!row || row.trashed_at !== null) return [];
  return pathTo(allMessages(db, conversationId), row.head_id)
    .filter((m) => m.content !== '' && (m.role === 'user' || m.state !== 'error'))
    .slice(-MAX_HISTORY + 1)
    .map((m) => ({ role: m.role, content: m.content }));
}

/**
 * A compared question and the answer the user kept, added after the branch on screen (the
 * conversation is created when it is new). It becomes the conversation's model.
 */
export function appendTurn(
  db: Db,
  conversationId: string,
  turn: Answer & ComparedTurn,
  now = Date.now(),
): void {
  transaction(db, () => {
    const row = db
      .prepare('SELECT trashed_at, head_id FROM conversations WHERE id = ?')
      .get(conversationId) as { trashed_at: number | null; head_id: string | null } | undefined;
    if (row?.trashed_at != null) throw new CoreError('not-found');
    if (!row)
      db.prepare(
        'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run(conversationId, titleFrom(turn.text), now, now);
    const userId = randomUUID();
    const answerId = randomUUID();
    db.prepare(
      "INSERT INTO messages (id, conversation_id, parent_id, role, content, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
    ).run(userId, conversationId, row?.head_id ?? null, turn.text, now);
    db.prepare(
      `INSERT INTO messages (id, conversation_id, parent_id, role, content, reasoning, model, model_name, provider, state, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      answerId,
      conversationId,
      userId,
      turn.content,
      turn.reasoning,
      turn.model,
      turn.modelName,
      turn.provider,
      turn.state,
      now,
    );
    db.prepare(
      'UPDATE conversations SET updated_at = ?, head_id = ?, account_id = ?, model = ?, model_name = ?, effort = ? WHERE id = ?',
    ).run(now, answerId, turn.accountId, turn.model, turn.modelName, turn.effort, conversationId);
  });
}

/** Saves a finished answer (also stopped or failed ones). A deleted conversation is ignored. */
export function finishTurn(db: Db, answerId: string, answer: Answer): void {
  db.prepare(
    'UPDATE messages SET content = ?, reasoning = ?, state = ?, error = ?, steps = ?, context = ? WHERE id = ?',
  ).run(
    answer.content,
    answer.reasoning,
    answer.state,
    answer.error ? JSON.stringify(answer.error) : null,
    answer.steps?.length ? JSON.stringify(answer.steps) : null,
    answer.context ? JSON.stringify(answer.context) : null,
    answerId,
  );
}
