import type { ArenaStats } from '@orquel/ipc-contract';
import { randomUUID } from 'node:crypto';
import type { Db } from './storage/db';

/** A model as the arena counts it: provider + model id, with the name it was shown under. */
export type ArenaModel = { provider: string; model: string; name: string };

const keyOf = (m: ArenaModel) => `${m.provider}/${m.model}`;

/** One kept compare answer and the models it was compared against (itself included). */
export function recordChoice(
  db: Db,
  choice: { chosen: ArenaModel; candidates: ArenaModel[]; blind: boolean },
  now = Date.now(),
): void {
  db.prepare(
    'INSERT INTO arena_choices (id, created_at, blind, chosen, candidates) VALUES (?, ?, ?, ?, ?)',
  ).run(
    randomUUID(),
    now,
    choice.blind ? 1 : 0,
    JSON.stringify(choice.chosen),
    JSON.stringify(choice.candidates),
  );
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};
const isModel = (v: unknown): v is ArenaModel => {
  const m = v as Partial<ArenaModel> | null;
  return (
    !!m &&
    typeof m.provider === 'string' &&
    typeof m.model === 'string' &&
    typeof m.name === 'string'
  );
};

/**
 * Per model: how often it was in a compare whose answer you kept, and how often its answer was the
 * one. Most picked first, then the best rate, then by name. Rows written by another version that do
 * not read back are skipped, not guessed.
 */
export function arenaStats(db: Db, blindOnly: boolean): ArenaStats {
  const rows = db
    .prepare('SELECT blind, chosen, candidates FROM arena_choices ORDER BY created_at')
    .all() as { blind: number; chosen: string; candidates: string }[];
  const models = new Map<string, ArenaStats['rows'][number]>();
  let choices = 0;
  let blind = 0;
  for (const row of rows) {
    const chosen = parse(row.chosen);
    const candidates = parse(row.candidates);
    if (!isModel(chosen) || !Array.isArray(candidates) || !candidates.every(isModel)) continue;
    choices++;
    if (row.blind) blind++;
    if (blindOnly && !row.blind) continue;
    for (const c of candidates) {
      const entry = models.get(keyOf(c)) ?? { ...c, picked: 0, compared: 0 };
      entry.name = c.name; // the latest name it was shown under
      entry.compared++;
      if (keyOf(c) === keyOf(chosen)) entry.picked++;
      models.set(keyOf(c), entry);
    }
  }
  const sorted = [...models.values()].sort(
    (a, b) =>
      b.picked - a.picked ||
      b.picked / b.compared - a.picked / a.compared ||
      a.name.localeCompare(b.name),
  );
  return { choices, blind, rows: sorted };
}

export function clearArena(db: Db): void {
  db.prepare('DELETE FROM arena_choices').run();
}
