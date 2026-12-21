import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { formatBytes, formatShort, formatUsd, formatWhen, priceFact } from './format';

const t = ((key: string, o?: { count: number }) =>
  ({
    'common.today': 'today',
    'common.yesterday': 'yesterday',
    'common.now': 'now',
    'common.minutes': `${o?.count} min`,
  })[key] ?? key) as TFunction;

describe('formatWhen', () => {
  const now = new Date(2026, 11, 1, 12, 0);
  it('names today and yesterday', () => {
    expect(formatWhen(new Date(2026, 11, 1, 9, 5).getTime(), 'en', t, now)).toBe('today 09:05');
    expect(formatWhen(new Date(2026, 10, 30, 21, 14).getTime(), 'en', t, now)).toBe(
      'yesterday 21:14',
    );
  });
  it('shows the date for older days and the year only when it differs', () => {
    expect(formatWhen(new Date(2026, 10, 28, 21, 14).getTime(), 'es', t, now)).toBe('28 nov 21:14');
    expect(formatWhen(new Date(2025, 10, 28, 8, 0).getTime(), 'en', t, now)).toMatch(/2025/);
  });
});

describe('formatShort', () => {
  const now = new Date(2026, 11, 4, 12, 0); // a friday
  const at = (...a: [number, number, number, number, number]) => new Date(...a).getTime();
  it('goes from minutes to the time, yesterday, the weekday and the date', () => {
    expect(formatShort(at(2026, 11, 4, 11, 59) + 30_000, 'en', t, now)).toBe('now');
    expect(formatShort(at(2026, 11, 4, 11, 48), 'en', t, now)).toBe('12 min');
    expect(formatShort(at(2026, 11, 4, 9, 5), 'en', t, now)).toBe('09:05');
    expect(formatShort(at(2026, 11, 3, 23, 0), 'en', t, now)).toBe('yesterday');
    expect(formatShort(at(2026, 10, 30, 10, 0), 'es', t, now)).toBe('lun');
    expect(formatShort(at(2026, 10, 27, 10, 0), 'es', t, now)).toBe('27 nov');
    expect(formatShort(at(2025, 10, 27, 10, 0), 'en', t, now)).toMatch(/2025/);
  });
});

describe('formatBytes', () => {
  it('uses binary units with one decimal under 10', () => {
    expect(formatBytes(0, 'en')).toBe('0 B');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(48 * 1024 * 1024, 'en')).toBe('48 MB');
    expect(formatBytes(1.25 * 1024 ** 3, 'es')).toBe('1,3 GB');
  });
});

describe('formatUsd', () => {
  it('shows cents, and amounts under half a cent as less than a cent', () => {
    expect(formatUsd(0, 'en')).toBe('$0.00');
    expect(formatUsd(18.4, 'en')).toBe('$18.40');
    expect(formatUsd(0.0004, 'en')).toBe('< $0.01');
    expect(formatUsd(0.006, 'en')).toBe('$0.01');
    expect(formatUsd(1234.5, 'es')).toBe('1234,50\u00a0$');
  });
});

describe('priceFact', () => {
  const p = (input: number, output: number) => ({ input, output });
  it('states how two list prices compare', () => {
    expect(priceFact(p(1, 4), p(5, 20))).toEqual({ key: 'fraction', n: 5 });
    expect(priceFact(p(3, 12), p(5, 20))).toEqual({ key: 'less', n: 40 });
    expect(priceFact(p(5, 20), p(5, 20))).toEqual({ key: 'same', n: 1 });
    expect(priceFact(p(6, 24), p(5, 20))).toEqual({ key: 'more', n: 20 });
    expect(priceFact(p(12.5, 50), p(5, 20))).toEqual({ key: 'times', n: 2.5 });
    expect(priceFact(p(0, 0), p(5, 20))).toEqual({ key: 'free', n: 0 });
  });
  it('says nothing against a free model', () => {
    expect(priceFact(p(1, 1), p(0, 0))).toBeNull();
  });
});
