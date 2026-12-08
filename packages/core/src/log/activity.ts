import type { ActivityQuery, ActivityRow } from '@orquel/ipc-contract';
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
  projectId?: string | null;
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

interface AgentRow {
  id: number;
  at: number;
  actor: string;
  kind: string;
  model: string | null;
  resource: string | null;
  rule: string | null;
  decision: ActivityRow['decision'];
  result: ActivityRow['result'];
  project_id: string | null;
  conversation_id: string | null;
}
const MAX_ROWS = 500;

/** Agent actions (file tools so far), newest first, filtered as the activity page asks. */
export function listAgentActivity(db: Db, query: ActivityQuery): ActivityRow[] {
  const where = ["kind LIKE 'agent.%'"];
  const args: (string | number)[] = [];
  const and = (clause: string, value: string | number) => {
    where.push(clause);
    args.push(value);
  };
  if (query.provider) and('actor = ?', query.provider);
  if (query.action) and('kind = ?', `agent.${query.action}`);
  if (query.decision) and('decision = ?', query.decision);
  if (query.since !== null) and('at >= ?', query.since);
  // shortcut: the newest 500 only, no paging; add a cursor when people need older entries here.
  const rows = db
    .prepare(
      `SELECT id, at, actor, kind, model, resource, rule, decision, result, project_id, conversation_id
         FROM activity_log WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT ${MAX_ROWS}`,
    )
    .all(...args) as AgentRow[];
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    provider: r.actor,
    model: r.model,
    action: r.kind.slice('agent.'.length),
    resource: r.resource,
    rule: r.rule,
    decision: r.decision,
    result: r.result,
    projectId: r.project_id,
    conversationId: r.conversation_id,
  }));
}
