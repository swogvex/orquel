import type { TFunction } from 'i18next';

/** "today 09:00", "yesterday 21:14" or "28 nov 21:14" (year added when it is not this year). */
export function formatWhen(ms: number, lang: string, t: TFunction, now = new Date()): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', hour12: false });
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (days === 0) return `${t('common.today')} ${time}`;
  if (days === 1) return `${t('common.yesterday')} ${time}`;
  const date = d
    .toLocaleDateString(lang, {
      day: 'numeric',
      month: 'short',
      ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    })
    .replace('.', '')
    .toLowerCase();
  return `${date} ${time}`;
}

/**
 * Short times for lists, newest first: "now", "12 min", "09:05" (today), "yesterday", "mon" (this
 * week), "29 nov", "29 nov 2025".
 */
export function formatShort(ms: number, lang: string, t: TFunction, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - ms) / 60_000);
  if (minutes < 1) return t('common.now');
  if (minutes < 60) return t('common.minutes', { count: minutes });
  const d = new Date(ms);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (days <= 0)
    return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (days === 1) return t('common.yesterday');
  const clean = (s: string) => s.replace('.', '').toLowerCase();
  if (days < 7) return clean(d.toLocaleDateString(lang, { weekday: 'short' }));
  return clean(
    d.toLocaleDateString(lang, {
      day: 'numeric',
      month: 'short',
      ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    }),
  );
}

/** Binary sizes with Windows-style labels: 512 KB, 48 MB, 1.2 GB. */
export function formatBytes(bytes: number, lang: string): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit > 0 && value < 10 ? 1 : 0;
  return `${value.toLocaleString(lang, { maximumFractionDigits: digits })} ${units[unit]}`;
}

/** US dollars, as providers bill: two decimals; a non-zero amount under a cent reads "< $0.01". */
export function formatUsd(amount: number, lang: string): string {
  const usd = (n: number) =>
    new Intl.NumberFormat(lang, {
      style: 'currency',
      currency: 'USD',
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(n);
  return amount > 0 && amount < 0.005 ? `< ${usd(0.01)}` : usd(amount);
}

export type Price = { input: number; output: number };
export type PriceFact = {
  key: 'free' | 'same' | 'fraction' | 'less' | 'times' | 'more';
  n: number;
};

/** How list price `a` (input + output per 1M) compares with `b`: a fact, never a judgement. */
export function priceFact(a: Price, b: Price): PriceFact | null {
  const x = a.input + a.output;
  const y = b.input + b.output;
  if (y <= 0) return null;
  if (x === 0) return { key: 'free', n: 0 };
  const r = x / y;
  if (Math.abs(r - 1) < 0.01) return { key: 'same', n: 1 };
  if (r <= 0.5) return { key: 'fraction', n: Math.round(1 / r) };
  if (r < 1) return { key: 'less', n: Math.round((1 - r) * 100) };
  if (r >= 2) return { key: 'times', n: Math.round(r * 10) / 10 };
  return { key: 'more', n: Math.round((r - 1) * 100) };
}
