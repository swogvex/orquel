import { describe, expect, it } from 'vitest';
import { restoreWindowState } from './window-state';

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
