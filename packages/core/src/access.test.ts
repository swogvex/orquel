import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreRequest } from '@orquel/ipc-contract';
import { needsLicence, syncTrial } from './access';
import { Core } from './core';
import { migrate, openDb, type Db } from './storage/db';
import { MIGRATIONS } from './storage/migrations';

const KEY = 'ab'.repeat(32);
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2027-02-01T10:00:00Z');
const ACCOUNT = '11111111-1111-4111-8111-111111111111';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orquel-access-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('trial', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(join(dir, 'a.db'), KEY);
    migrate(db, MIGRATIONS);
  });
  afterEach(() => db.close());

  it('gives 14 days with everything, then free mode', () => {
    expect(syncTrial(db, null, false, T0)).toMatchObject({ mode: 'trial', daysLeft: 14 });
    expect(syncTrial(db, null, false, T0 + 13.5 * DAY)).toMatchObject({
      mode: 'trial',
      daysLeft: 1,
    });
    expect(syncTrial(db, null, false, T0 + 14 * DAY)).toMatchObject({ mode: 'free', daysLeft: 0 });
  });

  it('a licence opens everything, and does not stop the trial from counting', () => {
    syncTrial(db, null, true, T0);
    expect(syncTrial(db, null, true, T0 + 30 * DAY).mode).toBe('licence');
    expect(syncTrial(db, null, false, T0 + 30 * DAY).mode).toBe('free');
  });

  it('moving the clock back gains nothing', () => {
    syncTrial(db, null, false, T0);
    syncTrial(db, null, false, T0 + 20 * DAY);
    expect(syncTrial(db, null, false, T0 + DAY).mode).toBe('free');
  });

  it('a lost database takes the start from the mark, and a lost or edited mark from the database', () => {
    const mark = { started: T0, seen: T0 + 20 * DAY };
    // New database, old mark.
    expect(syncTrial(db, mark, false, T0 + 20 * DAY).mode).toBe('free');
    // The database remembers it now: no mark, or one moved forward, changes nothing.
    expect(syncTrial(db, null, false, T0 + 20 * DAY).mode).toBe('free');
    const later = { started: T0 + 19 * DAY, seen: T0 + 19 * DAY };
    expect(syncTrial(db, later, false, T0 + 20 * DAY)).toMatchObject({ mode: 'free', mark });
  });
});

describe('free mode in the core', () => {
  const start = (gated: boolean) => {
    const core = new Core(dir, KEY);
    core.gated = gated;
    core.start();
    return core;
  };
  const refused = (core: Core, request: unknown) => {
    try {
      void core.handle(request as CoreRequest);
      return false;
    } catch (error) {
      if (error instanceof Error && error.message === 'licence') return true;
      throw error;
    }
  };

  it('is closed until the licence is checked, then follows it; the beta gates nothing', () => {
    const fact = { cmd: 'memory.save', text: 'uses pnpm' };
    const open = start(false);
    expect(refused(open, fact)).toBe(false);
    open.close();

    const core = start(true);
    expect(refused(core, fact)).toBe(true);
    core.handle({ cmd: 'licence.sync', licensed: false, mark: null });
    expect(refused(core, { ...fact, text: 'in the trial' })).toBe(false);
    core.handle({ cmd: 'licence.sync', licensed: false, mark: { started: 1, seen: 2 } });
    expect(refused(core, { ...fact, text: 'after it' })).toBe(true);
    core.handle({ cmd: 'licence.sync', licensed: true, mark: null });
    expect(refused(core, { ...fact, text: 'with a key' })).toBe(false);
    core.close();
  });

  it('keeps data, reading and stopping free', () => {
    const core = start(true);
    for (const request of [
      { cmd: 'conversations.list', view: 'active', query: '', limit: 10 },
      { cmd: 'memory.list' },
      { cmd: 'skills.list' },
      { cmd: 'tasks.list' },
      { cmd: 'tasks.pauseAll' },
      { cmd: 'tasks.resumeAll' },
      { cmd: 'usage.summary' },
      { cmd: 'usage.exportCsv' },
      { cmd: 'approvals.list' },
      { cmd: 'backup.create' },
      { cmd: 'backup.list' },
    ])
      expect(refused(core, request), request.cmd).toBe(false);
    core.close();
  });

  it('still recovers a damaged database', () => {
    const first = start(true);
    first.handle({ cmd: 'backup.create' });
    const id = first.handle({ cmd: 'backup.list' })[0]?.id ?? '';
    first.close();
    writeFileSync(join(dir, 'orquel.db'), Buffer.alloc(8192, 7));
    writeFileSync(join(dir, 'core.running'), '1');
    const core = start(true);
    expect(core.handle({ cmd: 'app.recoveryStatus' }).state).toBe('corrupt');
    expect(refused(core, { cmd: 'backup.restore', id })).toBe(false);
    expect(refused(core, { cmd: 'memory.list' })).toBe(false);
    core.close();
  });

  it('refuses new work and setups, not finishing, correcting or switching off', () => {
    const db = openDb(join(dir, 'b.db'), KEY);
    migrate(db, MIGRATIONS);
    const needs = (request: unknown) => needsLicence(request as CoreRequest, () => db);
    expect(needs({ cmd: 'tasks.act', action: 'restart' })).toBe(true);
    for (const action of ['resume', 'cancel', 'discard'])
      expect(needs({ cmd: 'tasks.act', action })).toBe(false);
    expect(needs({ cmd: 'mcp.toggle', enabled: true })).toBe(true);
    expect(needs({ cmd: 'mcp.toggle', enabled: false })).toBe(false);
    expect(needs({ cmd: 'memory.save', id: ACCOUNT })).toBe(false);
    const add = (provider: string) => ({ cmd: 'accounts.add', provider });
    expect(needs(add('openai'))).toBe(false);
    db.prepare(
      `INSERT INTO accounts (id, provider, alias, preferred, created_at) VALUES (?, 'openai', 'a', 1, 1)`,
    ).run(ACCOUNT);
    expect(needs(add('openai'))).toBe(true);
    expect(needs(add('anthropic'))).toBe(false);
    db.close();
  });
});
