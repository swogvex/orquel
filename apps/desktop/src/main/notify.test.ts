import type { Approval, TaskInfo } from '@orquel/ipc-contract';
import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { changes, menuLabel, placeFromArgs, snapshot, toastXml } from './notify';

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

describe('placeFromArgs', () => {
  it('takes only orquel://open/<known place>', () => {
    expect(placeFromArgs(['electron.exe', '.', 'orquel://open/approvals'])).toBe('approvals');
    expect(placeFromArgs(['ORQUEL://open/usage/'])).toBe('usage');
    for (const bad of [
      'orquel://open/settings',
      'orquel://open/tasks?x=1',
      'orquel://open/tasks#a',
      'orquel://evil/tasks',
      'orquel://open/../tasks/x',
      'orquel://open/../usage',
      'orquel://open/tasks/ ',
      'https://open/tasks',
      'orquel:open',
      '--orquel://open/tasks',
    ])
      expect(placeFromArgs([bad])).toBeNull();
  });
});

describe('toastXml', () => {
  it('escapes every text and links body and button to the place', () => {
    const out = toastXml({
      title: '[!] needed',
      body: 'a "task" <script>&</script>',
      place: 'approvals',
      action: "review's",
      silent: true,
      icon: 'C:\\app\\icon.png',
    });
    expect(out).toContain('<text>a &quot;task&quot; &lt;script&gt;&amp;&lt;/script&gt;</text>');
    expect(out).toContain('content="review&apos;s" arguments="orquel://open/approvals"');
    expect(out).toContain('launch="orquel://open/approvals" activationType="protocol"');
    expect(out).toContain('<audio silent="true"/>');
    expect(out).not.toContain('<script');
    expect(
      toastXml({ title: 'a', body: 'b', place: 'tasks', action: 'c', silent: false, icon: 'i' }),
    ).not.toContain('audio');
  });
});
