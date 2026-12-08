import type { PermissionCategory, ProviderId } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import { setPermission } from '../permissions';
import { allow } from './commands';
import type { Db } from '../storage/db';

export const MAX_PREVIEW = 20_000;

export interface ApprovalRequest {
  provider: ProviderId;
  model: string;
  /** null: a browser action in a chat without a project. */
  projectId: string | null;
  conversationId: string | null;
  taskId: string | null;
  runId: string;
  category: PermissionCategory;
  action: string;
  resource: string;
  preview: string | null;
  rule: string;
  untrusted: boolean;
  /** Commands: the list entry "always" adds; null where "always" is not offered. */
  alwaysEntry: string | null;
}
export type ApprovalState = 'pending' | 'allowed' | 'denied' | 'expired';
export type ApprovalAnswer = 'once' | 'always' | 'deny';
export interface Approval extends ApprovalRequest {
  id: string;
  createdAt: number;
  state: ApprovalState;
  decidedAt: number | null;
}

interface Row {
  id: string;
  created_at: number;
  provider: ProviderId;
  model: string;
  project_id: string | null;
  conversation_id: string | null;
  task_id: string | null;
  run_id: string;
  category: PermissionCategory;
  action: string;
  resource: string;
  preview: string | null;
  rule: string;
  untrusted: number;
  always_entry: string | null;
  state: ApprovalState;
  decided_at: number | null;
}
const toApproval = (r: Row): Approval => ({
  id: r.id,
  createdAt: r.created_at,
  provider: r.provider,
  model: r.model,
  projectId: r.project_id,
  conversationId: r.conversation_id,
  taskId: r.task_id,
  runId: r.run_id,
  category: r.category,
  action: r.action,
  resource: r.resource,
  preview: r.preview,
  rule: r.rule,
  untrusted: r.untrusted === 1,
  alwaysEntry: r.always_entry,
  state: r.state,
  decidedAt: r.decided_at,
});

/**
 * Agent actions waiting for the user. `ask` stores the request and resolves once it is answered, the
 * call is cancelled, or the app restarts (a waiting call does not survive a restart: it expires).
 * "Allow always" saves a rule for the project, only where a free rule is allowed (read, write).
 */
export class Approvals {
  private readonly waiting = new Map<string, (state: ApprovalState) => void>();

  constructor(
    private readonly db: () => Db,
    private readonly changed: () => void = () => undefined,
  ) {}

  /** At start: what waited before a restart has no caller any more. */
  expireLeftovers(now = Date.now()): void {
    this.db()
      .prepare("UPDATE approvals SET state = 'expired', decided_at = ? WHERE state = 'pending'")
      .run(now);
  }

  ask(
    request: ApprovalRequest,
    signal: AbortSignal,
    now = Date.now(),
  ): { id: string; answer: Promise<ApprovalState> } {
    if (signal.aborted) return { id: '', answer: Promise.resolve('expired') };
    const id = randomUUID();
    this.db()
      .prepare(
        `INSERT INTO approvals (id, created_at, provider, model, project_id, conversation_id, task_id,
           run_id, category, action, resource, preview, rule, untrusted, always_entry, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      )
      .run(
        id,
        now,
        request.provider,
        request.model,
        request.projectId,
        request.conversationId,
        request.taskId,
        request.runId,
        request.category,
        request.action,
        request.resource,
        request.preview?.slice(0, MAX_PREVIEW) ?? null,
        request.rule,
        request.untrusted ? 1 : 0,
        request.alwaysEntry,
      );
    const answered = new Promise<ApprovalState>((resolve) => {
      this.waiting.set(id, resolve);
      signal.addEventListener('abort', () => this.settle(id, 'expired', Date.now()), {
        once: true,
      });
    });
    this.changed();
    return { id, answer: answered };
  }

  answer(id: string, answer: ApprovalAnswer, now = Date.now()): Approval {
    const db = this.db();
    const row = db.prepare("SELECT * FROM approvals WHERE id = ? AND state = 'pending'").get(id) as
      Row | undefined;
    if (!row) throw new CoreError('not-found');
    // Deleting and the network never become free; a command joins the allow list only where the
    // request offered it (never installs or inline code).
    const command = row.category === 'execute' && row.always_entry !== null;
    if (answer === 'always' && row.category !== 'read' && row.category !== 'write' && !command)
      throw new CoreError('failed');
    if (answer === 'always' && command && row.always_entry) allow(db, row.always_entry, now);
    else if (answer === 'always') {
      // Browser actions never offer "always" (they have no project rule to save).
      if (!row.project_id) throw new CoreError('failed');
      setPermission(
        db,
        { scope: { kind: 'project', id: row.project_id }, category: row.category, value: 'free' },
        now,
      );
    }
    const state = answer === 'deny' ? 'denied' : 'allowed';
    logActivity(
      db,
      {
        kind: 'approval.answered',
        actor: 'user',
        summary: `${row.action} ${row.resource} · ${answer}`,
        model: row.model,
        projectId: row.project_id,
        conversationId: row.conversation_id,
        taskId: row.task_id,
        resource: row.resource,
        rule: row.rule,
        decision: state === 'allowed' ? 'allowed' : 'denied',
      },
      now,
    );
    this.settle(id, state, now);
    return toApproval({ ...row, state, decided_at: now });
  }

  /** Waiting first (oldest first), then the latest answered ones. */
  list(limit = 200): Approval[] {
    return (
      this.db()
        .prepare(
          `SELECT * FROM approvals ORDER BY state = 'pending' DESC,
             CASE WHEN state = 'pending' THEN created_at ELSE -created_at END LIMIT ?`,
        )
        .all(limit) as Row[]
    ).map(toApproval);
  }

  pendingCount(): number {
    return (
      this.db().prepare("SELECT count(*) AS n FROM approvals WHERE state = 'pending'").get() as {
        n: number;
      }
    ).n;
  }

  private settle(id: string, state: ApprovalState, now: number) {
    const resolve = this.waiting.get(id);
    this.waiting.delete(id);
    this.db()
      .prepare("UPDATE approvals SET state = ?, decided_at = ? WHERE id = ? AND state = 'pending'")
      .run(state, now, id);
    resolve?.(state);
    this.changed();
  }
}
