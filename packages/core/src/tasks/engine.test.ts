import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProviderError } from '../providers/types';
import { migrate, openDb, type Db } from '../storage/db';
import { backoff, finalPrompt, MAX_ATTEMPTS, MAX_PENDING, TaskEngine } from './engine';

const KEY = 'c'.repeat(64);
const CLOUD = '20000000-0000-4000-8000-00000000000a'; // anthropic: 3 at once
const LOCAL = '20000000-0000-4000-8000-00000000000b'; // ollama: 1 at once

const dbs: Db[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function database() {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-tasks-'));
  dirs.push(dir);
  const db = openDb(join(dir, 'orquel.db'), KEY);
  dbs.push(db);
  migrate(db);
  const add = db.prepare(
    'INSERT INTO accounts (id, provider, alias, preferred, key_hint, created_at) VALUES (?, ?, ?, 1, NULL, 0)',
  );
  add.run(CLOUD, 'anthropic', 'work');
  add.run(LOCAL, 'ollama', 'local');
  return db;
}

type Call = {
  messages?: { content: string }[];
  accountId: string;
  key: string | null;
  signal: AbortSignal;
  resolve: (text: string) => void;
  reject: (e: unknown) => void;
};

/** A provider whose calls stay open until the test answers them. */
function provider() {
  const calls: Call[] = [];
  return {
    calls,
    generate: (input: {
      accountId: string;
      key: string | null;
      signal: AbortSignal;
      messages?: { content: string }[];
    }) =>
      new Promise<{ content: string; input: number; output: number; stopReason: string }>(
        (resolve, reject) => {
          input.signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
          calls.push({
            ...input,
            resolve: (text) => resolve({ content: text, input: 1, output: 2, stopReason: 'end' }),
            reject,
          });
        },
      ),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const task = (accountId: string, n = 1) => ({
  title: `task ${n}`,
  prompt: `do ${n}`,
  accountId,
  model: 'm',
  effort: null,
  key: 'sk-test-key',
});

describe('task engine', () => {
  it('runs each provider on its own queue and limit', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const cloud = [1, 2, 3, 4, 5].map((n) => engine.create(task(CLOUD, n)));
    const local = [6, 7].map((n) => engine.create(task(LOCAL, n)));
    const state = (id: string) => engine.get(id).state;
    expect(cloud.map((t) => state(t.id))).toEqual([
      'running',
      'running',
      'running',
      'queued',
      'queued',
    ]);
    expect(local.map((t) => state(t.id))).toEqual(['running', 'queued']);
    // The key from main reaches the call; the page never had it.
    expect(p.calls[0]?.key).toBe('sk-test-key');

    // A rate limit on the cloud provider holds only its own task back.
    p.calls[0]?.reject(ProviderError.of('rate_limit', 429, 60_000));
    await tick();
    const limited = engine.get(cloud[0]?.id ?? '');
    expect(limited.state).toBe('queued');
    expect(limited.retryAt).toBeGreaterThan(Date.now() + 50_000);
    expect(limited.error?.kind).toBe('rate_limit');
    expect(state(cloud[3]?.id ?? '')).toBe('running'); // its free slot went to the next one
    const localCall = p.calls.find((c) => c.accountId === LOCAL);
    localCall?.resolve('done locally');
    await tick();
    expect(state(local[0]?.id ?? '')).toBe('done');
    expect(engine.get(local[0]?.id ?? '').result).toBe('done locally');
    expect(state(local[1]?.id ?? '')).toBe('running');
    expect(engine.list().tasks.find((t) => t.id === local[0]?.id)?.result).toBeNull(); // list stays light
    engine.stop();
  });

  it('starts nothing once stopped, even when a stopped call ends late', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const [first, second] = [1, 2].map((n) => engine.create(task(LOCAL, n)));
    expect(engine.get(second?.id ?? '').state).toBe('queued');
    engine.stop();
    await tick();
    await tick();
    expect(p.calls).toHaveLength(1);
    expect(engine.get(first?.id ?? '').state).toBe('running'); // quit writes nothing: it resumes next start
  });

  it('retries passing failures with back-off, then gives up', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
      Date.now,
      () => 0,
    );
    const t = engine.create(task(CLOUD));
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await tick();
      p.calls.at(-1)?.reject(ProviderError.of('server', 500));
      await tick();
      await tick();
    }
    const failed = engine.get(t.id);
    expect(failed.state).toBe('failed');
    expect(failed.attempts).toBe(MAX_ATTEMPTS);
    expect(p.calls).toHaveLength(MAX_ATTEMPTS);
    // A bad key is not retried.
    const bad = engine.create(task(CLOUD, 2));
    p.calls.at(-1)?.reject(ProviderError.of('auth', 401));
    await tick();
    expect(engine.get(bad.id).state).toBe('failed');
    expect(engine.get(bad.id).attempts).toBe(1);
  });

  it('back-off grows and honours the wait the provider asked for', () => {
    expect(backoff(1, null, () => 0)).toBe(2000);
    expect(backoff(3, null, () => 0)).toBe(8000);
    expect(backoff(1, null, () => 1)).toBe(3000);
    expect(backoff(1, 40_000, () => 0)).toBe(40_000);
  });

  it('the kill switch stops running calls and holds every queue until resumed', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const a = engine.create(task(LOCAL, 1));
    const b = engine.create(task(LOCAL, 2));
    engine.pauseAll();
    await tick();
    expect(p.calls[0]?.signal.aborted).toBe(true);
    expect(engine.get(a.id).state).toBe('paused');
    expect(engine.get(b.id).state).toBe('paused');
    const c = engine.create(task(CLOUD, 3));
    expect(engine.get(c.id).state).toBe('paused');
    expect(engine.list().paused).toBe(true);
    expect(p.calls).toHaveLength(1);

    engine.resumeAll();
    expect(engine.get(a.id).state).toBe('running');
    expect(engine.get(c.id).state).toBe('running');
    p.calls.at(-2)?.resolve('a');
    await tick();
    expect(engine.get(a.id).state).toBe('done');
    engine.stop();
  });

  // The next three were found by checking every order of these events, not by hand.
  it('a cancelled task stays cancelled when everything is paused before its call ends', async () => {
    const db = database();
    const engine = new TaskEngine(
      () => db,
      provider(),
      () => undefined,
    );
    const a = engine.create(task(LOCAL));
    engine.act(a.id, 'cancel', null);
    engine.pauseAll();
    await tick();
    expect(engine.get(a.id).state).toBe('cancelled');
    engine.resumeAll();
    expect(engine.get(a.id).state).toBe('cancelled');
    engine.stop();
  });

  it('pausing and resuming before a call has ended runs it again, not leaves it paused', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const a = engine.create(task(LOCAL));
    engine.pauseAll();
    engine.resumeAll();
    await tick();
    expect(engine.get(a.id).state).toBe('running');
    expect(p.calls).toHaveLength(2);
    engine.stop();
  });

  it('cancelling a task that is not running cancels the ones that need it at once', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const a = engine.create(task(LOCAL, 1));
    const b = engine.create({ ...task(LOCAL, 2), dependsOn: [a.id] });
    p.calls[0]?.reject(ProviderError.of('rate_limit', 429, 60_000));
    await tick(); // waiting for its next try
    engine.act(a.id, 'cancel', null);
    expect(engine.get(b.id).state).toBe('cancelled');
    engine.stop();
  });

  it('cancels a running or a waiting task', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const a = engine.create(task(LOCAL, 1));
    const b = engine.create(task(LOCAL, 2));
    engine.act(b.id, 'cancel', null);
    expect(engine.get(b.id).state).toBe('cancelled');
    engine.act(a.id, 'cancel', null);
    await tick();
    expect(engine.get(a.id).state).toBe('cancelled');
    expect(p.calls).toHaveLength(1);
  });

  it('after a crash nothing runs again on its own; resume needs the user and the key', async () => {
    const db = database();
    const p = provider();
    const before = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const running = before.create(task(CLOUD, 1));
    const waiting = before.create(task(LOCAL, 2));
    const queued = before.create(task(LOCAL, 3));
    // A step with side effects (a file write, from M6) left half done.
    db.prepare(
      `INSERT INTO task_steps (id, task_id, seq, kind, side_effects, inputs_hash, state, started_at)
       VALUES ('s-write', ?, 9, 'write', 1, 'h', 'running', 0)`,
    ).run(waiting.id);
    // The app dies here: no finish is ever written. A new start recovers.
    const after = new TaskEngine(
      () => db,
      provider(),
      () => undefined,
    );
    after.recover();
    expect(after.get(running.id).state).toBe('resumable');
    expect(after.get(queued.id).state).toBe('resumable');
    expect(after.get(waiting.id).state).toBe('interrupted');
    const steps = db.prepare(`SELECT state FROM task_steps WHERE state = 'running'`).all();
    expect(steps).toHaveLength(0);

    after.act(running.id, 'resume', 'sk-again');
    expect(after.get(running.id).state).toBe('running');
    after.act(waiting.id, 'discard', null);
    expect(after.get(waiting.id).state).toBe('cancelled');
    after.stop();
  });

  it('a task never runs again by itself after quit (stop writes nothing)', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const t = engine.create(task(CLOUD));
    engine.stop();
    await tick();
    expect(engine.get(t.id).state).toBe('running'); // left for recover() at the next start
  });

  it('refuses a task for an account that does not exist', () => {
    const db = database();
    const engine = new TaskEngine(
      () => db,
      provider(),
      () => undefined,
    );
    expect(() => engine.create(task('20000000-0000-4000-8000-0000000000ff'))).toThrow();
  });

  it('caps the unfinished tasks a page can pile up', () => {
    const db = database();
    const engine = new TaskEngine(
      () => db,
      provider(),
      () => undefined,
    );
    engine.pauseAll();
    for (let n = 0; n < MAX_PENDING; n++) engine.create(task(CLOUD, n));
    expect(() => engine.create(task(CLOUD, MAX_PENDING))).toThrow('busy');
  });

  it('a task waits for the tasks it depends on and gets their results', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const research = engine.create({ ...task(CLOUD, 1), title: 'research' });
    const draft = engine.create({ ...task(CLOUD, 2), title: 'draft', dependsOn: [research.id] });
    expect(engine.get(draft.id).state).toBe('queued'); // a free slot, but its input is not ready
    expect(p.calls).toHaveLength(1);
    p.calls[0]?.resolve('three facts');
    await tick();
    expect(engine.get(draft.id).state).toBe('running');
    const prompt = p.calls[1]?.messages?.[0]?.content ?? '';
    expect(prompt).toContain('do 2');
    expect(prompt).toContain('### research\nthree facts');
    expect(engine.get(draft.id).dependsOn).toEqual([research.id]);
    engine.stop();
  });

  it('a task whose input failed is cancelled, not run on half the facts', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const first = engine.create(task(CLOUD, 1));
    const second = engine.create({ ...task(CLOUD, 2), dependsOn: [first.id] });
    p.calls[0]?.reject(ProviderError.of('auth', 401));
    await tick();
    expect(engine.get(first.id).state).toBe('failed');
    expect(engine.get(second.id).state).toBe('cancelled');
    expect(p.calls).toHaveLength(1);
    expect(() => engine.create({ ...task(CLOUD, 3), dependsOn: ['nope'] })).toThrow();
  });

  it('two tasks never hold the same path at once', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const a = engine.create({ ...task(CLOUD, 1), resources: ['src/auth.ts'] });
    const b = engine.create({ ...task(CLOUD, 2), resources: ['SRC\\auth.ts'] }); // same path on Windows
    const c = engine.create({ ...task(CLOUD, 3), resources: ['docs/readme.md'] });
    expect(engine.get(a.id).state).toBe('running');
    expect(engine.get(b.id).state).toBe('queued');
    expect(engine.get(c.id).state).toBe('running');
    p.calls[0]?.resolve('done');
    await tick();
    expect(engine.get(b.id).state).toBe('running');
    engine.stop();
  });

  it('an approved plan runs its steps, then a final task for the coordinator', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
    );
    const step = (title: string, accountId: string, dependsOn: number[] = []) => ({
      title,
      prompt: `do ${title}`,
      accountId,
      model: 'm',
      effort: null,
      dependsOn,
      files: [],
    });
    const { planId } = engine.approve({
      request: 'refactor auth, then review it',
      coordinator: { accountId: CLOUD, model: 'boss', effort: null },
      steps: [step('refactor', CLOUD), step('review', LOCAL, [0])],
      keys: { [CLOUD]: 'sk-cloud', [LOCAL]: null },
    });
    const plan = engine
      .list()
      .tasks.filter((t) => t.planId === planId)
      .reverse();
    expect(plan.map((t) => t.title)).toEqual([
      'refactor',
      'review',
      'refactor auth, then review it',
    ]);
    const [refactor, review, final] = plan;
    expect(review?.dependsOn).toEqual([refactor?.id]);
    expect(final?.dependsOn).toEqual([refactor?.id, review?.id]);
    expect(final?.model).toBe('boss');
    expect(final?.final).toBe(true);
    // The user's words are kept; how to combine is added only when it is sent.
    expect(engine.get(final?.id ?? '').prompt).toBe('refactor auth, then review it');
    expect(p.calls[0]?.key).toBe('sk-cloud');
    p.calls[0]?.resolve('refactored');
    await tick();
    p.calls[1]?.resolve('looks fine');
    await tick();
    const last = p.calls[2]?.messages?.[0]?.content ?? '';
    expect(last.startsWith(finalPrompt('refactor auth, then review it'))).toBe(true);
    expect(last).toContain('### review\nlooks fine');
    // An unknown account refuses the whole plan before anything runs.
    const before = p.calls.length;
    expect(() =>
      engine.approve({
        request: 'x',
        coordinator: { accountId: CLOUD, model: 'boss', effort: null },
        steps: [step('a', CLOUD), step('b', '20000000-0000-4000-8000-0000000000ff')],
        keys: {},
      }),
    ).toThrow();
    expect(p.calls.length).toBe(before);
    engine.stop();
  });

  it('get gives every attempt as a step, for the replay timeline', async () => {
    const db = database();
    const p = provider();
    const engine = new TaskEngine(
      () => db,
      p,
      () => undefined,
      Date.now,
      () => 0,
    );
    const t = engine.create(task(CLOUD));
    p.calls[0]?.reject(ProviderError.of('server', 500));
    await tick();
    await tick();
    p.calls[1]?.resolve('ok');
    await tick();
    expect(engine.get(t.id).steps?.map((st) => [st.seq, st.state])).toEqual([
      [1, 'failed'],
      [2, 'done'],
    ]);
    expect(engine.list().tasks[0]?.steps).toBeNull();
  });

  it('a storm of pause and resume calls stays cheap and changes nothing twice', async () => {
    const db = database();
    const p = provider();
    let changes = 0;
    const engine = new TaskEngine(
      () => db,
      p,
      () => changes++,
    );
    engine.pauseAll();
    for (let n = 0; n < 300; n++) engine.create(task(LOCAL, n));
    const before = changes;
    engine.pauseAll(); // already paused: nothing happens
    expect(changes).toBe(before);
    const t0 = performance.now();
    for (let n = 0; n < 1000; n++) {
      if (n % 2) engine.resumeAll();
      else engine.pauseAll();
    }
    // Behaviour, not speed, is what counts here; the bound only catches the old minutes-long stall.
    expect(performance.now() - t0).toBeLessThan(30_000);
    engine.resumeAll();
    expect(engine.list().tasks.filter((t) => t.state === 'running')).toHaveLength(1); // one-at-a-time local queue
    engine.stop();
    // Every resume starts the next task again, so slow CI machines need more than the default 20 s.
  }, 60_000);
});
