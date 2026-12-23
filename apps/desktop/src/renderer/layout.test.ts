import { describe, expect, it } from 'vitest';
import {
  arrangement,
  cell,
  fractions,
  initialLayout,
  layoutReducer as reduce,
  MAX_PANELS,
  MIN_FRACTION,
  parseSession,
  parseTemplates,
  templateOf,
  type Layout,
} from './layout';

const C = { accountId: 'a', model: 'm', name: 'm', effort: null };
const conv = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const shown = (l: Layout) =>
  l.panels.map((p) => l.tabs.find((t) => t.id === p)?.conversationId ?? null);

describe('layout', () => {
  it('opens in the focused tab, reuses a tab that already has it, or opens a new tab', () => {
    let l = initialLayout(C, null);
    l = reduce(l, { type: 'open', conversationId: conv(1) });
    expect(l.tabs).toHaveLength(1);
    expect(shown(l)).toEqual([conv(1)]);
    l = reduce(l, { type: 'open', conversationId: conv(2), inNewTab: true });
    expect(l.tabs).toHaveLength(2);
    expect(shown(l)).toEqual([conv(2)]);
    expect(l.tabs[1]?.choice).toEqual(C); // a new tab keeps the model of the one it came from
    l = reduce(l, { type: 'open', conversationId: conv(1) });
    expect(l.tabs).toHaveLength(2);
    expect(shown(l)).toEqual([conv(1)]);
  });

  it('splits up to four panels and focuses a panel that already shows a tab', () => {
    let l = initialLayout(C, conv(1));
    for (let i = 0; i < 5; i++) l = reduce(l, { type: 'split', choice: C });
    expect(l.panels).toHaveLength(MAX_PANELS);
    expect(l.focused).toBe(3);
    l = reduce(l, { type: 'selectTab', id: l.panels[0] ?? '' });
    expect(l.focused).toBe(0);
    l = reduce(l, { type: 'closePanel', index: 0 });
    expect(l.panels).toHaveLength(3);
    expect(l.tabs).toHaveLength(4); // the tab stays, only its panel closes
    expect(l.focused).toBe(0);
  });

  it('closing a tab shows a hidden neighbour, or closes the panel, never leaves the window empty', () => {
    let l = initialLayout(C, conv(1));
    l = reduce(l, { type: 'open', conversationId: conv(2), inNewTab: true });
    l = reduce(l, { type: 'split', id: l.tabs[0]?.id, choice: C });
    expect(shown(l)).toEqual([conv(2), conv(1)]);
    l = reduce(l, { type: 'closeTab', id: l.tabs[1]?.id ?? '', choice: C });
    expect(shown(l)).toEqual([conv(1)]);
    l = reduce(l, { type: 'closeTab', id: l.tabs[0]?.id ?? '', choice: C });
    expect(l.tabs).toHaveLength(1);
    expect(shown(l)).toEqual([null]);
  });

  it('a conversation sent to the trash leaves its tabs as new conversations with new draft keys', () => {
    let l = initialLayout(C, conv(1));
    const key = l.tabs[0]?.draftKey;
    l = reduce(l, { type: 'renamed', conversationId: conv(1), title: 'x' });
    expect(l.tabs[0]?.title).toBe('x');
    l = reduce(l, { type: 'gone', conversationId: conv(1) });
    expect(l.tabs[0]).toMatchObject({ conversationId: null, title: null });
    expect(l.tabs[0]?.draftKey).not.toBe(key);
  });

  it('resizing keeps both neighbours at least MIN_FRACTION', () => {
    let l = initialLayout(C, null);
    l = reduce(l, { type: 'resize', axis: 'cols', index: 0, fraction: 0.05, count: 2 });
    expect(l.cols).toEqual([MIN_FRACTION, 1 - MIN_FRACTION]);
    l = reduce(l, { type: 'resize', axis: 'cols', index: 1, fraction: 0.9, count: 3 });
    expect(l.cols[1]).toBeCloseTo(1 / 3 + 1 / 3 - MIN_FRACTION);
    expect(fractions([0.5, 0.5], 3)).toHaveLength(3);
  });

  it('arranges three panels in columns only when each keeps ~360 px', () => {
    expect(arrangement(3, 1200)).toEqual({ cols: 3, rows: 1 });
    expect(arrangement(3, 900)).toEqual({ cols: 2, rows: 2 });
    expect(cell(2, 3, 2)).toEqual({ col: 1, row: 2, span: 2 });
    expect(arrangement(4, 3000)).toEqual({ cols: 2, rows: 2 });
  });

  it('restores a valid session and refuses a broken one', () => {
    let l = initialLayout(C, conv(1));
    l = reduce(l, { type: 'split', choice: null });
    const saved = JSON.parse(JSON.stringify(l)) as Layout;
    expect(parseSession(saved)).toMatchObject({ panels: l.panels, focused: 1 });
    expect(parseSession({ ...saved, panels: ['nope'] })).toBeNull();
    expect(parseSession({ ...saved, tabs: [] })).toBeNull();
    expect(parseSession('x')).toBeNull();
    expect(parseSession({ ...saved, cols: [5] })?.cols).toEqual([]);
  });
});

describe('templates', () => {
  it('save the shape and models, and applying one opens new conversations in that shape', () => {
    let l = initialLayout(C, conv(1));
    l = reduce(l, { type: 'split', choice: null });
    l = reduce(l, { type: 'resize', axis: 'cols', index: 0, fraction: 0.3, count: 2 });
    const template = templateOf(l, '  code  ');
    expect(template).toMatchObject({ name: 'code', panels: [C, null], focus: false });
    let other = initialLayout(null, conv(9));
    other = reduce(other, { type: 'applyTemplate', template });
    expect(other.tabs).toHaveLength(3);
    expect(shown(other)).toEqual([null, null]);
    expect(other.tabs[1]?.choice).toEqual(C);
    expect(other.cols[0]).toBeCloseTo(0.3);
  });

  it('skip anything malformed', () => {
    const ok = { name: 'x', panels: [C], cols: [], rows: [], focus: false };
    expect(
      parseTemplates([
        ok,
        { ...ok, name: '' },
        { ...ok, panels: [] },
        { ...ok, panels: [C, C, C, C, C] },
        7,
      ]),
    ).toEqual([ok]);
    expect(parseTemplates('x')).toEqual([]);
  });
});

describe('compare tabs', () => {
  it('open with the current model, keep their models across a restart, and become the kept conversation', () => {
    let l = initialLayout(C, conv(1));
    l = reduce(l, { type: 'openCompare', source: conv(1), choice: C });
    const tab = l.tabs[1];
    expect(tab?.compare).toEqual({ models: [C], blind: false, source: conv(1) });
    expect(l.panels).toEqual([tab?.id]);
    // Opening from the list while a compare tab has the focus opens a new tab.
    const other = reduce(l, { type: 'open', conversationId: conv(2) });
    expect(other.tabs).toHaveLength(3);
    const B = { ...C, model: 'b', name: 'b' };
    l = reduce(l, {
      type: 'setCompare',
      tabId: tab?.id ?? '',
      compare: { models: [C, B], blind: true, source: conv(1) },
    });
    expect(parseSession(JSON.parse(JSON.stringify(l)))?.tabs[1]?.compare).toEqual({
      models: [C, B],
      blind: true,
      source: conv(1),
    });
    l = reduce(l, { type: 'kept', tabId: tab?.id ?? '', conversationId: conv(1), choice: B });
    // The tab it was already open in, without the new answer, is gone.
    expect(l.tabs).toHaveLength(1);
    expect(l.tabs[0]).toMatchObject({ id: tab?.id, conversationId: conv(1), choice: B });
    expect(l.tabs[0]?.compare).toBeUndefined();
  });

  it('keep the focus on the kept answer when the old tab was in a panel before it', () => {
    let l = initialLayout(C, conv(1));
    l = reduce(l, { type: 'split', choice: C });
    l = reduce(l, { type: 'openCompare', source: conv(1), choice: C });
    const tabId = l.panels[1] ?? '';
    l = reduce(l, { type: 'closeTab', id: l.tabs[1]?.id ?? '', choice: C });
    expect(l.panels).toEqual([l.tabs[0]?.id, tabId]);
    l = reduce(l, { type: 'kept', tabId, conversationId: conv(1), choice: C });
    expect(l.panels).toEqual([tabId]);
    expect(l.focused).toBe(0);
  });
});

describe('artifact tabs', () => {
  it('open once per block, survive a restart, and never take a conversation over', () => {
    let l = initialLayout(C, conv(1));
    const ref = { messageId: conv(9), index: 1 };
    l = reduce(l, { type: 'openArtifact', artifact: ref });
    expect(l.tabs[1]?.artifact).toEqual(ref);
    expect(l.panels).toEqual([l.tabs[1]?.id]);
    // The same block again shows its tab instead of opening another.
    expect(reduce(l, { type: 'openArtifact', artifact: { ...ref } }).tabs).toHaveLength(2);
    // A conversation opened while the artifact has the focus gets its own tab.
    expect(reduce(l, { type: 'open', conversationId: conv(2) }).tabs).toHaveLength(3);
    expect(parseSession(JSON.parse(JSON.stringify(l)))?.tabs[1]?.artifact).toEqual(ref);
    const bad = JSON.parse(JSON.stringify(l)) as { tabs: { artifact?: unknown }[] };
    if (bad.tabs[1]) bad.tabs[1].artifact = { messageId: 'x', index: 99 };
    expect(parseSession(bad)?.tabs[1]?.artifact).toBeUndefined();
  });
});
