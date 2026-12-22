import type { AccessState, CoreRequest, TrialMark } from '@orquel/ipc-contract';
import type { Db } from './storage/db';

// What needs a licence (docs/ai/15): one model talking with the user is free; several at once, or a
// model acting on this PC, is not. Data, history, export, backups and stopping things always work.

export const TRIAL_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

/**
 * Commands refused in free mode. What already exists stays, and running work finishes. `db` is only
 * asked for when needed: with a damaged database, restoring a backup must still work.
 */
export function needsLicence(request: CoreRequest, db: () => Db): boolean {
  switch (request.cmd) {
    case 'chat.compare':
    case 'tasks.create':
    case 'tasks.plan':
    case 'tasks.approve':
    case 'recipes.save':
    case 'skills.create':
    case 'skills.preview':
    case 'skills.install':
    case 'mcp.add':
    case 'mcp.test':
      return true;
    // Resuming finishes work that was already started; starting over is new work.
    case 'tasks.act':
      return request.action === 'restart';
    case 'mcp.toggle':
      return request.enabled;
    case 'conversations.setBrowser':
      return request.browser;
    // Correcting a fact is free; adding one is not.
    case 'memory.save':
      return request.id === undefined;
    case 'accounts.add':
      return Boolean(
        db().prepare('SELECT 1 FROM accounts WHERE provider = ?').get(request.provider),
      );
    default:
      return false;
  }
}

/**
 * Joins the two copies of the trial (this database and main's mark): the earliest start and the
 * latest moment seen win, so losing or editing one copy, or moving the clock back, gains nothing.
 */
export function syncTrial(
  db: Db,
  mark: TrialMark | null,
  licensed: boolean,
  now = Date.now(),
): AccessState {
  const row = db.prepare('SELECT started, seen FROM trial WHERE id = 1').get() as
    TrialMark | undefined;
  const copies = [row, mark].filter((c) => c != null);
  const seen = Math.max(now, ...copies.map((c) => c.seen));
  const started = Math.min(seen, ...copies.map((c) => c.started));
  db.prepare(
    `INSERT INTO trial (id, started, seen) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET started = excluded.started, seen = excluded.seen`,
  ).run(started, seen);
  const daysLeft = Math.max(0, Math.ceil((started + TRIAL_DAYS * DAY - seen) / DAY));
  return {
    mode: licensed ? 'licence' : daysLeft > 0 ? 'trial' : 'free',
    daysLeft,
    mark: { started, seen },
  };
}
