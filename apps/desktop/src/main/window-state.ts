export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface WindowState {
  bounds?: Rect;
  maximized: boolean;
}

const isInt = (v: unknown): v is number => Number.isSafeInteger(v);

/**
 * Validates a saved window state against the current displays. Bounds are kept only when the
 * title bar is still reachable on some display (monitors can be unplugged between sessions).
 */
export function restoreWindowState(raw: unknown, workAreas: Rect[], min: Rect): WindowState {
  if (typeof raw !== 'object' || raw === null) return { maximized: false };
  const { x, y, width, height, maximized } = raw as Record<string, unknown>;
  const state: WindowState = { maximized: maximized === true };
  if (!isInt(x) || !isInt(y) || !isInt(width) || !isInt(height)) return state;

  // The top 40 px strip is the drag region; at least 100 px of it must be on a display.
  const area = workAreas.find(
    (a) =>
      Math.min(x + width, a.x + a.width) - Math.max(x, a.x) >= 100 &&
      y >= a.y &&
      y + 40 <= a.y + a.height,
  );
  if (!area) return state;
  state.bounds = {
    x,
    y,
    width: Math.min(Math.max(width, min.width), area.width),
    height: Math.min(Math.max(height, min.height), area.height),
  };
  return state;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Most conversation windows brought back at start. */
export const MAX_DETACHED = 8;

/**
 * The conversation windows open when the app last closed (saved next to the main window state).
 * Anything malformed is skipped; bounds are checked against the displays when each window opens.
 */
export function savedDetached(raw: unknown): (Rect & { conversationId: string })[] {
  const list = (raw as { detached?: unknown } | null)?.detached;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: (Rect & { conversationId: string })[] = [];
  for (const item of list.slice(0, MAX_DETACHED)) {
    const { conversationId, x, y, width, height } = (item ?? {}) as Record<string, unknown>;
    if (typeof conversationId !== 'string' || !UUID.test(conversationId)) continue;
    if (!isInt(x) || !isInt(y) || !isInt(width) || !isInt(height) || seen.has(conversationId))
      continue;
    seen.add(conversationId);
    out.push({ conversationId, x, y, width, height });
  }
  return out;
}
