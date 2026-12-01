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
