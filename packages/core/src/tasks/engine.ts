import { createHash, randomUUID } from 'node:crypto';
import {
  lockKey,
  ProviderErrorInfo,
  ProviderId,
  queueLimit,
  type Coordinator,
  type PlanStep,
  type TaskAction,
  type TaskInfo,
  type TaskStepInfo,
  type TaskList,
  type TaskState,
} from '@orquel/ipc-contract';
import { CoreError } from '../errors';
import { logActivity } from '../log/activity';
import { toErrorInfo, type ProviderService } from '../providers/service';
import type { Db } from '../storage/db';

/** Tries per task for failures that may pass (rate limit, server, timeout, network). */
export const MAX_ATTEMPTS = 3;
/** Unfinished tasks kept at once: a page (or a script in it) cannot fill the disk with them. */
export const MAX_PENDING = 500;
/** Tasks running at once across every provider: a guard for this PC's memory and CPU. */
export const MAX_RUNNING = 8;
const RETRYABLE = new Set(['rate_limit', 'server', 'timeout', 'network']);
const UNFINISHED: TaskState[] = ['queued', 'running', 'waiting_approval', 'paused'];

/** Exponential back-off with jitter; a longer wait the provider asked for always wins. */
export function backoff(attempt: number, retryAfterMs: number | null, random = Math.random) {
  const base = 2000 * 2 ** Math.max(0, attempt - 1);
  return Math.max(retryAfterMs ?? 0, Math.round(base + base * 0.5 * random()));
}

interface Row {
  id: string;
  title: string;
  prompt: string;
  account_id: string | null;
  provider: string;
  model: string;
  effort: string | null;
  state: TaskState;
  error: string | null;
  result: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  attempts: number;
  retry_at: number | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  steps_done: number;
  depends_on: string;
  resources: string;
  plan_id: string | null;
  final: number;
}

const strings = (raw: string): string[] => {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const SELECT = `SELECT t.*, (SELECT COUNT(*) FROM task_steps s WHERE s.task_id = t.id AND s.state = 'done')
  AS steps_done FROM tasks t`;

function toInfo(row: Row, full: boolean, steps: TaskStepInfo[] | null = null): TaskInfo {
  let error: ProviderErrorInfo | null = null;
  try {
    error = row.error ? ProviderErrorInfo.parse(JSON.parse(row.error)) : null;
  } catch {
    error = null;
  }
  return {
    id: row.id,
    title: row.title,
    accountId: row.account_id,
    provider: ProviderId.catch('custom').parse(row.provider),
    model: row.model,
    effort: row.effort,
    state: row.state,
    error,
    prompt: full ? row.prompt : null,
    result: full ? row.result : null,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    attempts: row.attempts,
    retryAt: row.retry_at,
    stepsDone: row.steps_done,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    dependsOn: strings(row.depends_on),
    resources: strings(row.resources),
    planId: row.plan_id,
    final: row.final === 1,
    steps,
  };
}

/** The words a coordinator's final task gets: the request, then every result (added by the engine). */
export const finalPrompt = (request: string) =>
  `The user asked:\n\n${request}\n\nThe tasks below were done for this request. Combine their results into one clear, complete final answer for the user. Do not mention the tasks themselves.`;

type Stop = 'cancel' | 'pause' | 'shutdown';

/**
 * Runs tasks in the background through one queue per provider: each provider has its own limit of
 * tasks at once and its own back-off, so a limit on one never holds up another. Keys live in memory
 * only, for as long as a task can still run; after a restart main hands them in again on resume.
 */
export class TaskEngine {
  private paused = false;
  private readonly keys = new Map<string, string | null>();
  private readonly running = new Map<
    string,
    { provider: string; controller: AbortController; stop: Stop | null; locks: string[] }
  >();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly db: () => Db,
    private readonly providers: Pick<ProviderService, 'generate'>,
    private readonly changed: () => void,
    private readonly now: () => number = Date.now,
    private readonly wait: typeof backoff = backoff,
  ) {}

  /**
   * At start nothing runs. A step left running had no side effects (a model call) → the task can be
   * resumed; one with side effects (from M6) → interrupted, the user decides. Never re-run silently.
   */
  recover(): void {
    this.stopped = false;
    const db = this.db();
    const t = this.now();
    db.transaction(() => {
      const touched = db
        .prepare(
          `SELECT task_id AS id FROM task_steps WHERE state = 'running' AND side_effects = 1`,
        )
        .all() as { id: string }[];
      db.prepare(
        `UPDATE task_steps SET state = 'interrupted', finished_at = ? WHERE state = 'running'`,
      ).run(t);
      const unfinished = UNFINISHED.map(() => '?').join(', ');
      db.prepare(
        `UPDATE tasks SET state = 'resumable', retry_at = NULL WHERE state IN (${unfinished})`,
      ).run(...UNFINISHED);
      for (const { id } of touched)
        db.prepare(`UPDATE tasks SET state = 'interrupted' WHERE id = ?`).run(id);
    })();
  }

  list(): TaskList {
    const rows = this.db()
      .prepare(`${SELECT} ORDER BY t.created_at DESC, t.rowid DESC LIMIT 500`)
      .all() as Row[];
    return { paused: this.paused, tasks: rows.map((r) => toInfo(r, false)) };
  }

  get(id: string): TaskInfo {
    const row = this.db().prepare(`${SELECT} WHERE t.id = ?`).get(id) as Row | undefined;
    if (!row) throw new CoreError('not-found');
    const steps = (
      this.db()
        .prepare(
          `SELECT seq, kind, state, side_effects, started_at, finished_at FROM task_steps
           WHERE task_id = ? ORDER BY seq`,
        )
        .all(id) as {
        seq: number;
        kind: string;
        state: TaskStepInfo['state'];
        side_effects: number;
        started_at: number;
        finished_at: number | null;
      }[]
    ).map((st) => ({
      seq: st.seq,
      kind: st.kind,
      state: st.state,
      sideEffects: st.side_effects === 1,
      startedAt: st.started_at,
      finishedAt: st.finished_at,
    }));
    return toInfo(row, true, steps);
  }

  create(input: {
    title: string;
    prompt: string;
    accountId: string;
    model: string;
    effort: string | null;
    key: string | null;
    dependsOn?: string[];
    resources?: string[];
    planId?: string | null;
    final?: boolean;
  }): TaskInfo {
    const db = this.db();
    const dependsOn = input.dependsOn ?? [];
    for (const dep of dependsOn)
      if (!db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(dep))
        throw new CoreError('not-found');
    const account = db
      .prepare('SELECT provider FROM accounts WHERE id = ?')
      .get(input.accountId) as { provider: string } | undefined;
    if (!account) throw new CoreError('not-found');
    const pending = db
      .prepare(`SELECT COUNT(*) AS n FROM tasks WHERE state NOT IN ('done', 'failed', 'cancelled')`)
      .get() as { n: number };
    if (pending.n >= MAX_PENDING) throw new CoreError('busy');
    const id = randomUUID();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO tasks (id, title, prompt, account_id, provider, model, effort, state, created_at,
           depends_on, resources, plan_id, final)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.title,
        input.prompt,
        input.accountId,
        account.provider,
        input.model,
        input.effort,
        this.paused ? 'paused' : 'queued',
        this.now(),
        JSON.stringify(dependsOn),
        JSON.stringify(input.resources ?? []),
        input.planId ?? null,
        input.final ? 1 : 0,
      );
      logActivity(db, {
        kind: 'task.created',
        actor: 'user',
        summary: `Task for ${account.provider} · ${input.model}`,
        data: { taskId: id },
      });
    })();
    this.keys.set(id, input.key);
    this.pump();
    this.changed();
    return this.get(id);
  }

  /**
   * An approved plan: one task per step (each waits for the steps it depends on and gets their
   * results), then a final task for the coordinator that combines them all. All or nothing.
   */
  approve(input: {
    request: string;
    coordinator: Coordinator;
    steps: PlanStep[];
    keys: Record<string, string | null>;
  }): { planId: string } {
    const planId = randomUUID();
    const ids: string[] = [];
    const db = this.db();
    // Checked before anything is created: a step that starts at once must never be rolled back.
    const accounts = new Set([
      input.coordinator.accountId,
      ...input.steps.map((st) => st.accountId),
    ]);
    for (const id of accounts)
      if (!db.prepare('SELECT 1 FROM accounts WHERE id = ?').get(id))
        throw new CoreError('not-found');
    const pending = db
      .prepare(`SELECT COUNT(*) AS n FROM tasks WHERE state NOT IN ('done', 'failed', 'cancelled')`)
      .get() as { n: number };
    if (pending.n + input.steps.length + 1 > MAX_PENDING) throw new CoreError('busy');
    db.transaction(() => {
      for (const step of input.steps) {
        const task = this.create({
          title: step.title,
          prompt: step.prompt,
          accountId: step.accountId,
          model: step.model,
          effort: step.effort,
          key: input.keys[step.accountId] ?? null,
          dependsOn: step.dependsOn.map((i) => ids[i] ?? ''),
          resources: step.files,
          planId,
        });
        ids.push(task.id);
      }
      this.create({
        title: input.request.split('\n')[0]?.slice(0, 120) || 'plan',
        prompt: input.request,
        final: true,
        accountId: input.coordinator.accountId,
        model: input.coordinator.model,
        effort: input.coordinator.effort,
        key: input.keys[input.coordinator.accountId] ?? null,
        dependsOn: ids,
        resources: [],
        planId,
      });
    })();
    return { planId };
  }

  act(id: string, action: TaskAction, key: string | null): void {
    const task = this.get(id);
    const live = this.running.get(id);
    if (action === 'cancel' || action === 'discard') {
      if (live) {
        live.stop = 'cancel';
        live.controller.abort();
        return;
      }
      if (task.state === 'done' || task.state === 'cancelled') return;
      this.setState(id, 'cancelled', { finished: true });
      this.keys.delete(id);
      this.pump(); // the tasks that need it will never start
    } else {
      if (live || task.state === 'queued') return;
      if (task.state === 'done' && action === 'resume') return;
      const db = this.db();
      if (action === 'restart')
        db.prepare(
          `UPDATE tasks SET result = NULL, input_tokens = NULL, output_tokens = NULL, attempts = 0,
           finished_at = NULL WHERE id = ?`,
        ).run(id);
      db.prepare(
        `UPDATE tasks SET error = NULL, retry_at = NULL, finished_at = NULL WHERE id = ?`,
      ).run(id);
      this.keys.set(id, key);
      this.setState(id, this.paused ? 'paused' : 'queued');
      this.pump();
    }
    this.changed();
  }

  /** The kill switch: stops every running call (and its CLI process tree) and holds every queue. */
  pauseAll(): void {
    // Already paused: nothing to do (a page firing thousands of these must cost nothing).
    if (this.paused) return;
    this.paused = true;
    for (const live of this.running.values()) {
      live.stop ??= 'pause'; // one the user cancelled stays cancelled
      live.controller.abort();
    }
    this.db().prepare(`UPDATE tasks SET state = 'paused' WHERE state = 'queued'`).run();
    this.changed();
  }

  resumeAll(): void {
    if (!this.paused) return;
    this.paused = false;
    // One statement; pump() turns any task whose key is gone (restart) into "resumable".
    this.db().prepare(`UPDATE tasks SET state = 'queued' WHERE state = 'paused'`).run();
    this.pump();
    this.changed();
  }

  /** Quit: stops the calls but writes nothing, so the next start offers to resume them. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const live of this.running.values()) {
      live.stop = 'shutdown';
      live.controller.abort();
    }
  }

  /** The prompt, followed by the results of the tasks it depends on. */
  private withResults(row: Row): string {
    const deps = strings(row.depends_on);
    const prompt = row.final === 1 ? finalPrompt(row.prompt) : row.prompt;
    if (!deps.length) return prompt;
    const parts = deps.map((dep) => {
      const r = this.db().prepare('SELECT title, result FROM tasks WHERE id = ?').get(dep) as
        { title: string; result: string | null } | undefined;
      return `### ${r?.title ?? dep}\n${r?.result ?? ''}`;
    });
    return `${prompt}\n\nResults of the tasks this one builds on:\n\n${parts.join('\n\n')}`;
  }

  private setState(id: string, state: TaskState, opts: { finished?: boolean } = {}) {
    this.db()
      .prepare(`UPDATE tasks SET state = ?, finished_at = COALESCE(?, finished_at) WHERE id = ?`)
      .run(state, opts.finished ? this.now() : null, id);
  }

  /** Starts whatever may start now; wakes itself up for the next back-off that ends. */
  private pump(): void {
    // After quit, a call that ends late must not wake the queue against a closed database.
    if (this.paused || this.stopped) return;
    clearTimeout(this.timer);
    const t = this.now();
    let wake = Infinity;
    // Only what deciding needs: prompts and results stay on disk until a task actually starts.
    const queued = this.db()
      .prepare(
        `SELECT id, provider, account_id, retry_at, depends_on, resources FROM tasks
         WHERE state = 'queued' ORDER BY created_at, rowid`,
      )
      .all() as Pick<
      Row,
      'id' | 'provider' | 'account_id' | 'retry_at' | 'depends_on' | 'resources'
    >[];
    // Per pass, not per row: how many run per provider, and each provider's limit.
    const busyBy = new Map<string, number>();
    for (const r of this.running.values())
      busyBy.set(r.provider, (busyBy.get(r.provider) ?? 0) + 1);
    const limitOf = new Map<string, number>();
    const limit = (provider: string) => {
      let n = limitOf.get(provider);
      if (n === undefined)
        limitOf.set(provider, (n = queueLimit(ProviderId.catch('custom').parse(provider))));
      return n;
    };
    for (const row of queued) {
      if (this.running.size >= MAX_RUNNING) break;
      if ((busyBy.get(row.provider) ?? 0) >= limit(row.provider)) continue;
      if (row.retry_at !== null && row.retry_at > t) {
        wake = Math.min(wake, row.retry_at);
        continue;
      }
      const deps = strings(row.depends_on);
      if (deps.length) {
        const states = deps.map(
          (dep) =>
            (
              this.db().prepare('SELECT state FROM tasks WHERE id = ?').get(dep) as
                { state: TaskState } | undefined
            )?.state,
        );
        // A task it needs will not finish: this one cannot do its part either.
        if (states.some((st) => st === undefined || st === 'failed' || st === 'cancelled')) {
          this.setState(row.id, 'cancelled', { finished: true });
          this.keys.delete(row.id);
          continue;
        }
        if (states.some((st) => st !== 'done')) continue;
      }
      const wants = new Set(strings(row.resources).map(lockKey));
      if (wants.size && [...this.running.values()].some((r) => r.locks.some((l) => wants.has(l))))
        continue; // another running task holds one of its paths
      if (!this.keys.has(row.id) || row.account_id === null) {
        // Its key is gone (restart) or its account was removed: it waits for the user.
        this.setState(row.id, 'resumable');
        continue;
      }
      const full = this.db().prepare('SELECT * FROM tasks WHERE id = ?').get(row.id) as
        Row | undefined;
      if (!full) continue;
      this.start(full);
      busyBy.set(row.provider, (busyBy.get(row.provider) ?? 0) + 1);
    }
    if (wake !== Infinity) {
      this.timer = setTimeout(() => this.pump(), Math.max(0, wake - t));
      this.timer.unref?.();
    }
  }

  private start(row: Row): void {
    const db = this.db();
    const controller = new AbortController();
    const live = {
      provider: row.provider,
      controller,
      stop: null as Stop | null,
      locks: strings(row.resources).map(lockKey),
    };
    this.running.set(row.id, live);
    const stepId = randomUUID();
    const hash = createHash('sha256')
      .update(JSON.stringify([row.model, row.effort, row.prompt]))
      .digest('hex');
    db.transaction(() => {
      db.prepare(
        `UPDATE tasks SET state = 'running', attempts = attempts + 1, retry_at = NULL,
         started_at = COALESCE(started_at, ?) WHERE id = ?`,
      ).run(this.now(), row.id);
      // Written before the call: a crash from here on leaves a record of what was in flight.
      db.prepare(
        `INSERT INTO task_steps (id, task_id, seq, kind, side_effects, inputs_hash, state, started_at)
         VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM task_steps WHERE task_id = ?),
                 'model', 0, ?, 'running', ?)`,
      ).run(stepId, row.id, row.id, hash, this.now());
    })();
    const attempts = row.attempts + 1;
    void this.providers
      .generate({
        accountId: row.account_id ?? '',
        key: this.keys.get(row.id) ?? null,
        model: row.model,
        effort: row.effort,
        messages: [{ role: 'user', content: this.withResults(row) }],
        signal: controller.signal,
        skills: true,
      })
      .then(
        (answer) => this.finish(row, stepId, live.stop, { answer }),
        (error: unknown) => this.finish(row, stepId, live.stop, { error, attempts }),
      )
      .finally(() => {
        this.running.delete(row.id);
        this.pump();
        this.changed();
      });
    this.changed();
  }

  private finish(
    row: Row,
    stepId: string,
    stop: Stop | null,
    out:
      | { answer: { content: string; input: number; output: number } }
      | { error: unknown; attempts: number },
  ): void {
    if (stop === 'shutdown') return;
    const db = this.db();
    const t = this.now();
    const step = (state: string) =>
      db
        .prepare(`UPDATE task_steps SET state = ?, finished_at = ? WHERE id = ?`)
        .run(state, t, stepId);
    try {
      db.transaction(() => {
        if (stop) {
          step('cancelled');
          // Resumed before the call ended: it goes back to the queue.
          const held = this.paused ? 'paused' : 'queued';
          this.setState(row.id, stop === 'pause' ? held : 'cancelled', {
            finished: stop === 'cancel',
          });
          if (stop === 'cancel') this.keys.delete(row.id);
          return;
        }
        if ('answer' in out) {
          step('done');
          db.prepare(
            `UPDATE tasks SET state = 'done', result = ?, input_tokens = ?, output_tokens = ?, error = NULL,
             finished_at = ? WHERE id = ?`,
          ).run(out.answer.content, out.answer.input, out.answer.output, t, row.id);
          this.keys.delete(row.id);
          logActivity(db, {
            kind: 'task.done',
            actor: 'agent',
            summary: `Task finished`,
            data: { taskId: row.id },
          });
          return;
        }
        const info = toErrorInfo(out.error);
        // The account's cap: the task waits, paused, until the cap is raised or the month turns.
        if (info.kind === 'cap' || info.kind === 'cap_other') {
          step('cancelled');
          db.prepare(`UPDATE tasks SET state = 'paused', error = ? WHERE id = ?`).run(
            JSON.stringify(info),
            row.id,
          );
          return;
        }
        step('failed');
        const again = RETRYABLE.has(info.kind) && out.attempts < MAX_ATTEMPTS;
        if (again)
          db.prepare(`UPDATE tasks SET state = 'queued', error = ?, retry_at = ? WHERE id = ?`).run(
            JSON.stringify(info),
            t + this.wait(out.attempts, info.retryAfterMs),
            row.id,
          );
        else {
          db.prepare(
            `UPDATE tasks SET state = 'failed', error = ?, finished_at = ? WHERE id = ?`,
          ).run(JSON.stringify(info), t, row.id);
          this.keys.delete(row.id);
          logActivity(db, {
            kind: 'task.failed',
            actor: 'agent',
            summary: `Task failed: ${info.kind}`,
            data: { taskId: row.id },
          });
        }
      })();
    } catch (error) {
      // Closed database (quit during the call): the next start offers to resume it.
      console.error('task result not saved', error);
    }
  }
}
