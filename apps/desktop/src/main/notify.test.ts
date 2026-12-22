import type { Approval, TaskInfo } from '@orquel/ipc-contract';
import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { changes, menuLabel, snapshot } from './notify';

const task = (over: Partial<TaskInfo>): TaskInfo =>
  ({
    id: 't1',
    title: 'refactor auth',
    state: 'running',
    error: null,
    startedAt: 0,
    finishedAt: null,
    model: 'm',
    ...over,
  }) as TaskInfo;
const approval = (over: Partial<Approval>): Approval =>
  ({ id: 'a1', state: 'pending', model: 'm', resource: 'x.ts', ...over }) as Approval;

describe('changes', () => {
  it('only takes note the first time', () => {
    expect(changes(null, [task({ state: 'failed' })], [approval({})])).toEqual([]);
  });

  it('reports long tasks done, failures, caps and new approvals', () => {
    const prev = snapshot(
      [task({ id: 'a' }), task({ id: 'b' }), task({ id: 'c' }), task({ id: 'd' })],
      [],
    );
    const now = [
      task({ id: 'a', state: 'done', finishedAt: 6 * 60_000 }),
      task({ id: 'b', state: 'done', finishedAt: 30_000 }),
      task({ id: 'c', state: 'failed', error: { kind: 'auth' } as TaskInfo['error'] }),
      task({ id: 'd', state: 'paused', error: { kind: 'cap' } as TaskInfo['error'] }),
    ];
    expect(changes(prev, now, [approval({})]).map((e) => e.kind)).toEqual([
      'done',
      'failed',
      'cap',
      'approval',
    ]);
    expect(changes(prev, now, [])[0]).toMatchObject({ kind: 'done', minutes: 6 });
  });

  it('says nothing twice, nor for a pause the person asked for', () => {
    const prev = snapshot([task({ state: 'failed' }), task({ id: 'p' })], [approval({})]);
    expect(
      changes(
        prev,
        [task({ state: 'failed' }), task({ id: 'p', state: 'paused' })],
        [approval({})],
      ),
    ).toEqual([]);
  });
});

describe('translate', () => {
  it('formats plurals in both languages', () => {
    expect(translate('en', 'tray.status', { tasks: 1, approvals: 0 })).toBe(
      '1 task running · nothing waiting for you',
    );
    expect(translate('es', 'closeAsk.title', { count: 3 })).toBe('¿cerrar con 3 tareas en curso?');
  });

  it('falls back to the key when it is missing', () => {
    expect(translate('en', 'no.such.key')).toBe('no.such.key');
  });
});

describe('menuLabel', () => {
  it('keeps "&" literal and cuts long titles', () => {
    expect(menuLabel('docs & tests')).toBe('docs && tests');
    expect(menuLabel('x'.repeat(80))).toHaveLength(60);
  });
});
