import { describe, expect, it } from 'vitest';
import { MAX_DETACHED, restoreWindowState, savedDetached } from './window-state';

const screen = [{ x: 0, y: 0, width: 1920, height: 1040 }];
const min = { x: 0, y: 0, width: 960, height: 640 };

describe('restoreWindowState', () => {
  it('keeps valid bounds on a visible display', () => {
    const saved = { x: 100, y: 50, width: 1280, height: 800, maximized: true };
    expect(restoreWindowState(saved, screen, min)).toEqual({
      bounds: { x: 100, y: 50, width: 1280, height: 800 },
      maximized: true,
    });
  });

  it('drops bounds that sit on a display that is gone', () => {
    const saved = { x: 2500, y: 100, width: 1280, height: 800 };
    expect(restoreWindowState(saved, screen, min)).toEqual({ maximized: false });
  });

  it('drops bounds whose title bar is above the screen', () => {
    expect(restoreWindowState({ x: 0, y: -20, width: 1280, height: 800 }, screen, min).bounds).toBe(
      undefined,
    );
  });

  it('clamps size between the minimum and the display', () => {
    const r = restoreWindowState({ x: 0, y: 0, width: 300, height: 5000 }, screen, min);
    expect(r.bounds).toEqual({ x: 0, y: 0, width: 960, height: 1040 });
  });

  it.each([undefined, null, 'x', { x: '1', y: 0, width: 1, height: 1 }, { x: 1.5 }])(
    'ignores malformed data %#',
    (raw) => {
      expect(restoreWindowState(raw, screen, min).bounds).toBeUndefined();
    },
  );
});

describe('savedDetached', () => {
  const id = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const w = { x: 10, y: 10, width: 700, height: 600 };
  it('keeps valid conversation windows, once each, and skips anything else', () => {
    expect(
      savedDetached({
        detached: [
          { conversationId: id(1), ...w },
          { conversationId: id(1), ...w },
          { conversationId: '../x', ...w },
          { conversationId: id(2), ...w, width: 'big' },
          null,
        ],
      }),
    ).toEqual([{ conversationId: id(1), ...w }]);
    expect(savedDetached(null)).toEqual([]);
    expect(savedDetached({ detached: 'x' })).toEqual([]);
  });
  it('brings back at most MAX_DETACHED', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ conversationId: id(i), ...w }));
    expect(savedDetached({ detached: many })).toHaveLength(MAX_DETACHED);
  });
});
