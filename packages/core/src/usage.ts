import type {
  CapPolicy,
  ExportResult,
  ProviderErrorKind,
  UsageAccount,
  UsageSummary,
} from '@orquel/ipc-contract';
import { PRICES_CHECKED_AT } from './providers/prices';
import type { Db } from './storage/db';

const DAY_MS = 86_400_000;
const DAYS = 14;

/** One answered request. `cost` is USD at list prices when it arrived, or null when unknown. */
export function recordUsage(
  db: Db,
  row: { accountId: string; model: string; input: number; output: number; cost: number | null },
  at = Date.now(),
): void {
  const tokens = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
  db.prepare(
    'INSERT INTO usage (account_id, model, input, output, cost, at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    row.accountId,
    row.model.slice(0, 200),
    tokens(row.input),
    tokens(row.output),
    row.cost !== null && Number.isFinite(row.cost) && row.cost >= 0 ? row.cost : null,
    at,
  );
}

/** Local midnight of the day `at` falls in, and the first instant of its month. */
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const startOfMonth = (at: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
};
const daysInMonth = (at: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
};

/**
 * This month's spend per account (local calendar), the last 14 days and the pace: what the month
 * would end at if the rest of it went like the part so far. Every account is listed, with or without
 * usage.
 */
export function usageSummary(db: Db, now = Date.now()): UsageSummary {
  const month = startOfMonth(now);
  const today = startOfDay(now);
  // Day boundaries in local time (a DST change makes one day 23 or 25 hours long).
  const dayStarts = Array.from({ length: DAYS }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (DAYS - 1 - i));
    return d.getTime();
  });
  const from = Math.min(month, dayStarts[0] ?? today);
  const accounts = db.prepare('SELECT id FROM accounts ORDER BY provider, created_at').all() as {
    id: string;
  }[];
  const rows = db
    .prepare('SELECT account_id, input, output, cost, at FROM usage WHERE at >= ? AND at <= ?')
    .all(from, now) as {
    account_id: string;
    input: number;
    output: number;
    cost: number | null;
    at: number;
  }[];

  const byAccount = new Map<string, UsageAccount>(
    accounts.map(({ id }) => [
      id,
      {
        accountId: id,
        month: 0,
        today: 0,
        unpriced: 0,
        requests: 0,
        tokens: 0,
        days: Array<number>(DAYS).fill(0),
        projected: null,
      },
    ]),
  );
  let tokensToday = 0;
  for (const r of rows) {
    const a = byAccount.get(r.account_id);
    if (!a) continue;
    const cost = r.cost ?? 0;
    if (r.at >= month) {
      a.requests++;
      a.tokens += r.input + r.output;
      if (r.cost === null) a.unpriced++;
      a.month += cost;
    }
    if (r.at >= today) {
      a.today += cost;
      tokensToday += r.input + r.output;
    }
    const day = dayStarts.findLastIndex((start) => r.at >= start);
    if (day >= 0) a.days[day] = (a.days[day] ?? 0) + cost;
  }
  // Pace over the elapsed part of the month; at least one day, so the first hours don't explode.
  const elapsedDays = Math.max(1, (now - month) / DAY_MS);
  for (const a of byAccount.values())
    if (a.month > 0) a.projected = (a.month / elapsedDays) * daysInMonth(now);

  const list = [...byAccount.values()];
  return {
    capPolicy: capPolicy(db),
    month: list.reduce((sum, a) => sum + a.month, 0),
    today: list.reduce((sum, a) => sum + a.today, 0),
    tokensToday,
    accounts: list,
    pricesCheckedAt: PRICES_CHECKED_AT,
  };
}

export function capPolicy(db: Db): CapPolicy {
  const row = db.prepare('SELECT cap_policy FROM usage_settings WHERE id = 1').get() as
    { cap_policy: CapPolicy } | undefined;
  return row?.cap_policy ?? 'pause';
}

export function setCapPolicy(db: Db, policy: CapPolicy): void {
  db.prepare('UPDATE usage_settings SET cap_policy = ? WHERE id = 1').run(policy);
}

/** Known spend of one account since the start of this local month (USD). */
function spentThisMonth(db: Db, accountId: string, now: number): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(cost), 0) AS spent FROM usage WHERE account_id = ? AND at >= ?')
    .get(accountId, startOfMonth(now)) as { spent: number };
  return row.spent;
}

/**
 * Whether a new request on this account must wait for its cap: null when it may go (no cap, under
 * it, or the policy only warns). `cap_other` when the policy suggests and another account of the
 * same provider is still under its own cap (or has none).
 */
export function capBlock(
  db: Db,
  accountId: string,
  now = Date.now(),
): Extract<ProviderErrorKind, 'cap' | 'cap_other'> | null {
  const account = db.prepare('SELECT provider, cap FROM accounts WHERE id = ?').get(accountId) as
    { provider: string; cap: number | null } | undefined;
  if (!account || account.cap === null) return null;
  const policy = capPolicy(db);
  if (policy === 'warn' || spentThisMonth(db, accountId, now) < account.cap) return null;
  if (policy === 'pause') return 'cap';
  const others = db
    .prepare('SELECT id, cap FROM accounts WHERE provider = ? AND id <> ?')
    .all(account.provider, accountId) as { id: string; cap: number | null }[];
  const room = others.some((o) => o.cap === null || spentThisMonth(db, o.id, now) < o.cap);
  return room ? 'cap_other' : 'cap';
}

/** Saves an account's monthly cap (null = none) and its warning percentage. */
export function setCap(db: Db, accountId: string, cap: number | null, capWarn: number): boolean {
  return (
    db
      .prepare('UPDATE accounts SET cap = ?, cap_warn = ? WHERE id = ?')
      .run(cap === null ? null : Math.round(cap * 100) / 100, capWarn, accountId).changes > 0
  );
}

/** A spreadsheet cell: quoted, and text that a spreadsheet would run as a formula made inert. */
const cell = (value: string | number) => {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

/** Every recorded request, oldest first, as CSV (UTC times; cost empty when unknown). */
export function usageCsv(db: Db, now = Date.now()): ExportResult {
  const rows = db
    .prepare(
      `SELECT u.at, a.provider, a.alias, u.model, u.input, u.output, u.cost
         FROM usage u JOIN accounts a ON a.id = u.account_id ORDER BY u.at, u.id`,
    )
    .all() as {
    at: number;
    provider: string;
    alias: string;
    model: string;
    input: number;
    output: number;
    cost: number | null;
  }[];
  const lines = [
    ['time_utc', 'provider', 'account', 'model', 'input_tokens', 'output_tokens', 'cost_usd']
      .map(cell)
      .join(','),
    ...rows.map((r) =>
      [
        new Date(r.at).toISOString(),
        r.provider,
        r.alias,
        r.model,
        r.input,
        r.output,
        r.cost === null ? '' : r.cost.toFixed(6),
      ]
        .map(cell)
        .join(','),
    ),
  ];
  const date = new Date(now).toISOString().slice(0, 10);
  return { filename: `orquel-usage-${date}.csv`, content: `${lines.join('\r\n')}\r\n` };
}
