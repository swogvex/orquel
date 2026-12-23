import type { Db } from './db';

/**
 * Turns user text into a safe FTS5 query: every word becomes a quoted prefix term, so operators
 * and quotes typed by the user are matched literally instead of being parsed as query syntax.
 */
export function toFtsQuery(text: string): string | undefined {
  const words = text.match(/[\p{L}\p{N}_]+/gu)?.slice(0, 16);
  return words?.length ? words.map((w) => `"${w}"*`).join(' ') : undefined;
}

export interface MessageHit {
  id: string;
  conversationId: string;
  snippet: string;
}

/** Messages matching every word, best match first; for a single letter, newest first. */
export function searchMessages(db: Db, text: string, limit = 50): MessageHit[] {
  const query = toFtsQuery(text);
  if (!query) return [];
  // One letter is in most messages: ranking them all is slow and says nothing.
  const order = text.trim().length < 2 ? 'messages_fts.rowid DESC' : 'rank';
  return db
    .prepare(
      `SELECT m.id AS id, m.conversation_id AS conversationId,
              snippet(messages_fts, 0, '[', ']', '…', 12) AS snippet
       FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
       WHERE messages_fts MATCH ? ORDER BY ${order} LIMIT ?`,
    )
    .all(query, limit) as unknown as MessageHit[];
}
