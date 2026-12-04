/**
 * Where the reader left each conversation (pixels from the top), per PC. A conversation read to the
 * end has no entry: it opens at its latest message, as new answers arrive there. Positions are only
 * numbers, so local storage is fine (the text itself stays in the encrypted database).
 */
const KEY = 'orquel.scroll';
/** Most conversations remembered; the oldest entries go first. */
export const MAX_POSITIONS = 200;

function load(): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw).filter(([, v]) => typeof v === 'number' && Number.isFinite(v) && v >= 0),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

export function readScroll(conversationId: string): number | null {
  return load()[conversationId] ?? null;
}

/** null = read to the end (forget the position). */
export function writeScroll(conversationId: string, top: number | null): void {
  // Re-added last, so the most recently read stay when the oldest are dropped.
  const others = Object.entries(load()).filter(([id]) => id !== conversationId);
  const entries = (
    top === null ? others : [...others, [conversationId, Math.round(top)] as const]
  ).slice(-MAX_POSITIONS);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Not remembered; reading still works.
  }
}
