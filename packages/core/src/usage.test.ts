import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageSummary, type ChatEvent } from '@orquel/ipc-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { Core } from './core';
import { createAdapters } from './providers/service';
import { unknownModel } from './providers/types';
import { costOf, listPrice } from './providers/prices';
import { migrate, openDb, type Db } from './storage/db';
import { capBlock, recordUsage, setCap, setCapPolicy, usageCsv, usageSummary } from './usage';

const A = '20000000-0000-4000-8000-00000000000a';
const B = '20000000-0000-4000-8000-00000000000b';
const dbs: Db[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(): Db {
  const dir = mkdtempSync(join(tmpdir(), 'orquel-usage-'));
  dirs.push(dir);
  const db = openDb(join(dir, 'orquel.db'), 'e'.repeat(64));
  dbs.push(db);
  migrate(db);
  const add = db.prepare(
    'INSERT INTO accounts (id, provider, alias, preferred, created_at) VALUES (?, ?, ?, 1, ?)',
  );
  add.run(A, 'anthropic', '=work', 1);
  add.run(B, 'openai', 'main', 2);
  return db;
}

const tokens = (input: number, output: number) => ({ input, output });

describe('prices', () => {
  it('prices a model and its dated snapshot the same', () => {
    expect(costOf('anthropic', 'claude-opus-5-6', tokens(1_000_000, 0), null)).toBe(4);
    expect(costOf('anthropic', 'claude-haiku-4-5-20251001', tokens(0, 1_000_000), null)).toBe(5);
  });

  it('charges the long rate on every token above the threshold only', () => {
    expect(costOf('anthropic', 'claude-haiku-5-5', tokens(100_000, 0), null)).toBeCloseTo(0.01);
    expect(costOf('anthropic', 'claude-haiku-5-5', tokens(100_001, 1_000_000), null)).toBeCloseTo(
      0.050_000_5 + 2.5,
    );
    // xAI: the long rate starts at 200k exactly.
    expect(costOf('xai', 'grok-4.7', tokens(200_000, 0), null)).toBeCloseTo(0.8);
    expect(costOf('xai', 'grok-4.7', tokens(199_999, 0), null)).toBeCloseTo(0.4, 5);
  });

  it('follows DeepSeek peak hours (UTC, weekdays) and Gemini dated changes', () => {
    const monday = (h: number) => new Date(Date.UTC(2026, 11, 21, h));
    const sat = new Date(Date.UTC(2026, 11, 19, 2));
    const m = tokens(1_000_000, 0);
    expect(costOf('deepseek', 'deepseek-flash', m, null, monday(2))).toBe(0.3);
    expect(costOf('deepseek', 'deepseek-flash', m, null, monday(4))).toBe(0.15);
    expect(costOf('deepseek', 'deepseek-flash', m, null, sat)).toBe(0.15);
    expect(costOf('google', 'gemini-3.8-flash', m, null, new Date('2026-12-31T23:00Z'))).toBe(0.75);
    expect(costOf('google', 'gemini-3.8-flash', m, null, new Date('2027-01-01T00:00Z'))).toBe(1.5);
  });

  it('is free on this PC, unknown for CLIs and unlisted models, live for OpenRouter', () => {
    expect(costOf('ollama', 'gemma3:270m', tokens(9, 9), null)).toBe(0);
    expect(costOf('claude-code', 'claude-opus-5-6', tokens(9, 9), null)).toBeNull();
    expect(costOf('mistral', 'mistral-large-latest', tokens(9, 9), null)).toBeNull();
    expect(costOf('google', 'gemini-4-argon', tokens(9, 9), null)).toBeNull();
    expect(costOf('openrouter', 'x/y', tokens(1_000_000, 1_000_000), { input: 1, output: 2 })).toBe(
      3,
    );
    expect(listPrice('openai', unknownModel('gpt-6-luna'))).toEqual({ input: 0.1, output: 0.5 });
    expect(listPrice('lmstudio', unknownModel('any'))).toEqual({ input: 0, output: 0 });
    expect(listPrice('custom', unknownModel('any'))).toBeNull();
  });
});

describe('usage', () => {
  it('sums the month, today and 14 days per account, and projects the month', () => {
    const db = setup();
    const now = new Date(2026, 11, 11, 12).getTime(); // 11 Dec, noon local
    const day = (d: number) => new Date(2026, 11, d, 9).getTime();
    recordUsage(db, { accountId: A, model: 'm', input: 10, output: 5, cost: 1 }, day(11));
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: 2 }, day(1));
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: null }, day(10));
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: 4 }, day(-2)); // 28 Nov
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: 8 }, now + 1); // future

    const summary = UsageSummary.parse(usageSummary(db, now));
    const a = summary.accounts.find((x) => x.accountId === A);
    expect(a).toMatchObject({ month: 3, today: 1, unpriced: 1, requests: 3, tokens: 19 });
    expect(a?.days.at(-1)).toBe(1);
    expect(a?.days.at(-2)).toBe(0); // the unpriced day counts nothing
    expect(a?.days[0]).toBe(4); // 28 Nov is 13 days before 11 Dec
    expect(a?.projected).toBeCloseTo((3 / 10.5) * 31);
    expect(summary.accounts.find((x) => x.accountId === B)).toMatchObject({
      month: 0,
      projected: null,
    });
    expect(summary).toMatchObject({ month: 3, today: 1, tokensToday: 15 });
  });

  it('saves caps in whole cents and refuses an unknown account', () => {
    const db = setup();
    expect(setCap(db, A, 12.5, 75)).toBe(true);
    expect(db.prepare('SELECT cap, cap_warn FROM accounts WHERE id = ?').get(A)).toEqual({
      cap: 12.5,
      cap_warn: 75,
    });
    expect(setCap(db, A, null, 80)).toBe(true);
    expect(setCap(db, '20000000-0000-4000-8000-0000000000ff', 1, 80)).toBe(false);
  });

  it('exports CSV with formulas made inert and deleted accounts gone', () => {
    const db = setup();
    recordUsage(db, { accountId: A, model: '+cmd|calc', input: 3, output: 4, cost: 0.5 }, 0);
    recordUsage(db, { accountId: B, model: 'gpt "q"', input: 1, output: 2, cost: null }, 1);
    const { filename, content } = usageCsv(db, Date.UTC(2026, 11, 21));
    expect(filename).toBe('orquel-usage-2026-12-21.csv');
    const lines = content.trim().split('\r\n');
    expect(lines[1]).toBe(
      `"1970-01-01T00:00:00.000Z","anthropic","'=work","'+cmd|calc","3","4","0.500000"`,
    );
    expect(lines[2]).toContain(`"gpt ""q""","1","2",""`);
    db.prepare('DELETE FROM accounts WHERE id = ?').run(B);
    expect(usageCsv(db).content.trim().split('\r\n')).toHaveLength(2);
  });
});

describe('cap policy', () => {
  it('lets requests through under the cap and decides at it by the policy', () => {
    const db = setup();
    const C = '20000000-0000-4000-8000-00000000000c';
    db.prepare(
      "INSERT INTO accounts (id, provider, alias, preferred, created_at) VALUES (?, 'anthropic', 'home', 0, 3)",
    ).run(C);
    const now = new Date(2026, 11, 15).getTime();
    expect(capBlock(db, A, now)).toBeNull(); // no cap
    setCap(db, A, 5, 80);
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: 4.99 }, now - 1000);
    expect(capBlock(db, A, now)).toBeNull();
    // Unknown prices never count towards a cap.
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: null }, now - 900);
    expect(capBlock(db, A, now)).toBeNull();
    recordUsage(db, { accountId: A, model: 'm', input: 1, output: 1, cost: 0.01 }, now - 800);
    expect(usageSummary(db, now).capPolicy).toBe('pause');
    expect(capBlock(db, A, now)).toBe('cap');
    setCapPolicy(db, 'suggest');
    expect(capBlock(db, A, now)).toBe('cap_other'); // C has no cap
    setCap(db, C, 1, 80);
    recordUsage(db, { accountId: C, model: 'm', input: 1, output: 1, cost: 2 }, now - 700);
    expect(capBlock(db, A, now)).toBe('cap'); // C is over its own cap too
    setCapPolicy(db, 'warn');
    expect(capBlock(db, A, now)).toBeNull();
    // A new month starts from zero.
    setCapPolicy(db, 'pause');
    expect(capBlock(db, A, new Date(2027, 0, 1).getTime())).toBeNull();
  });
});

describe('usage from answers', () => {
  it('records each request a chat makes, with its cost, through the core', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-usage-core-'));
    dirs.push(dir);
    const events: ChatEvent[] = [];
    const adapters = createAdapters(async () => new Response(null, { status: 500 }));
    adapters.ollama = {
      listModels: async () => ({ models: [], limits: null }),
      async *send() {
        yield { type: 'text', delta: 'ok' };
        yield { type: 'usage', input: 7, output: 3 };
        yield { type: 'done', stopReason: 'end' };
      },
    };
    const core = new Core(dir, 'f'.repeat(64), undefined, (e) => events.push(e), adapters);
    core.start();
    try {
      core.handle({
        cmd: 'accounts.add',
        id: A,
        provider: 'ollama',
        alias: 'local',
        keyHint: null,
        preferred: true,
        baseUrl: null,
      });
      core.handle({
        cmd: 'chat.send',
        streamId: crypto.randomUUID(),
        conversationId: '30000000-0000-4000-8000-000000000001',
        accountId: A,
        key: null,
        model: 'gemma3:270m',
        modelName: 'gemma3:270m',
        effort: null,
        text: 'hello',
        editOf: null,
      });
      await expect.poll(() => core.handle({ cmd: 'usage.summary' }).accounts[0]?.requests).toBe(1);
      expect(core.handle({ cmd: 'usage.summary' }).accounts[0]).toMatchObject({
        month: 0,
        unpriced: 0,
        tokens: 10,
      });
      expect(events.some((e) => e.type === 'usage')).toBe(true); // the page still gets it
      core.handle({ cmd: 'usage.setCap', accountId: A, cap: 5, capWarn: 90 });
      expect(core.handle({ cmd: 'accounts.list' })[0]).toMatchObject({ cap: 5, capWarn: 90 });
      expect(core.handle({ cmd: 'usage.summary' }).capPolicy).toBe('pause');
      core.handle({ cmd: 'usage.setPolicy', policy: 'warn' });
      expect(core.handle({ cmd: 'usage.summary' }).capPolicy).toBe('warn');
    } finally {
      core.close();
    }
  });
});

describe('a capped account', () => {
  it('answers a chat with a cap error and never calls the provider', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orquel-usage-cap-'));
    dirs.push(dir);
    const events: ChatEvent[] = [];
    let calls = 0;
    const adapters = createAdapters(async () => new Response(null, { status: 500 }));
    adapters.openai = {
      listModels: async () => ({ models: [], limits: null }),
      async *send() {
        calls++;
        yield { type: 'text', delta: 'ok' };
        yield { type: 'usage', input: 200_000, output: 0 };
        yield { type: 'done', stopReason: 'end' };
      },
    };
    const core = new Core(dir, 'f'.repeat(64), undefined, (e) => events.push(e), adapters);
    core.start();
    try {
      core.handle({
        cmd: 'accounts.add',
        id: B,
        provider: 'openai',
        alias: 'main',
        keyHint: 'abcd',
        preferred: true,
        baseUrl: null,
      });
      core.handle({ cmd: 'usage.setCap', accountId: B, cap: 0.3, capWarn: 80 });
      const send = async () => {
        const streamId = crypto.randomUUID();
        core.handle({
          cmd: 'chat.send',
          streamId,
          conversationId: crypto.randomUUID(),
          accountId: B,
          key: 'sk-test-0000',
          model: 'gpt-6-sol',
          modelName: 'gpt-6-sol',
          effort: null,
          text: 'hello',
          editOf: null,
        });
        await expect
          .poll(() => events.some((e) => e.streamId === streamId && e.type === 'done'))
          .toBe(true);
        return events.filter((e) => e.streamId === streamId);
      };
      // 200k input tokens of gpt-6-sol at $2 per 1M = $0.40: over the $0.30 cap after this answer.
      expect((await send()).some((e) => e.type === 'error')).toBe(false);
      expect(core.handle({ cmd: 'usage.summary' }).accounts[0]?.month).toBeCloseTo(0.4);
      const second = await send();
      expect(second.find((e) => e.type === 'error')).toMatchObject({ error: { kind: 'cap' } });
      expect(calls).toBe(1);
      // A task on the capped account waits, paused with the reason, instead of failing.
      const task = core.handle({
        cmd: 'tasks.create',
        title: 'summary',
        prompt: 'summarise',
        accountId: B,
        model: 'gpt-6-sol',
        effort: null,
        key: 'sk-test-0000',
      });
      await expect.poll(() => core.handle({ cmd: 'tasks.get', id: task.id }).state).toBe('paused');
      expect(core.handle({ cmd: 'tasks.get', id: task.id }).error?.kind).toBe('cap');
      expect(calls).toBe(1);
    } finally {
      core.close();
    }
  });
});
