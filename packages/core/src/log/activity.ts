import type { Db } from '../storage/db';

const DAY = 24 * 60 * 60 * 1000;
export const ACTIVITY_RETENTION_DAYS = 90;

export interface ActivityEntry {
  kind: string;
  /** Who did it: 'user', 'app' or a provider/agent id. */
  actor: string;
  summary: string;
  data?: unknown;
  /** Agent actions: where, on what, by which rule, and how it ended. */
  model?: string;
  projectId?: string;
  conversationId?: string | null;
  taskId?: string | null;
  resource?: string;
  rule?: string;
  decision?: 'free' | 'allowed' | 'denied' | 'blocked';
  result?: 'ok' | 'failed';
}

/** Appends one entry. `data` is stored as JSON; never pass secrets or message content here. */
export function logActivity(db: Db, entry: ActivityEntry, now = Date.now()): void {
  db.prepare(
    `INSERT INTO activity_log (at, kind, actor, summary, data, model, project_id, conversation_id,
       task_id, resource, rule, decision, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now,
    entry.kind,
    entry.actor,
    entry.summary,
    entry.data === undefined ? null : JSON.stringify(entry.data),
    entry.model ?? null,
    entry.projectId ?? null,
    entry.conversationId ?? null,
    entry.taskId ?? null,
    entry.resource ?? null,
    entry.rule ?? null,
    entry.decision ?? null,
    entry.result ?? null,
  );
}

/** Deletes entries older than the retention window. Returns how many were removed. */
export function pruneActivity(db: Db, days = ACTIVITY_RETENTION_DAYS, now = Date.now()): number {
  return Number(db.prepare('DELETE FROM activity_log WHERE at < ?').run(now - days * DAY).changes);
}
