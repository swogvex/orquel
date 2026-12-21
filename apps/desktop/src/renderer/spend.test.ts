import type { AccountInfo, UsageAccount } from '@orquel/ipc-contract';
import { describe, expect, it } from 'vitest';
import { parseAmount } from './CapDialog';
import { paceOf } from './SpendSection';

const account = (o: Partial<AccountInfo>): AccountInfo => ({
  id: '20000000-0000-4000-8000-000000000001',
  provider: 'anthropic',
  alias: 'work',
  preferred: true,
  keyHint: 'abcd',
  createdAt: 0,
  limits: null,
  keyState: 'unknown',
  baseUrl: null,
  cap: 10,
  capWarn: 80,
  ...o,
});
const usage = (month: number, projected: number | null): UsageAccount => ({
  accountId: '20000000-0000-4000-8000-000000000001',
  month,
  today: 0,
  unpriced: 0,
  requests: 1,
  tokens: 1,
  days: Array<number>(14).fill(0),
  projected,
});

describe('parseAmount', () => {
  it('reads dollars with a dot or a comma, up to cents', () => {
    expect(parseAmount('20')).toBe(20);
    expect(parseAmount(' 12,50 ')).toBe(12.5);
    expect(parseAmount('0.01')).toBe(0.01);
    expect(parseAmount('1000000')).toBe(1_000_000);
  });
  it('refuses zero, fractions of a cent, signs, words and huge amounts', () => {
    for (const bad of ['0', '0.001', '-5', '5e3', 'ten', '1,000.50', '1000001', ''])
      expect(parseAmount(bad)).toBeNull();
  });
});

describe('paceOf', () => {
  it('names CLIs, local runtimes and accounts without a cap', () => {
    expect(paceOf(account({ provider: 'claude-code' }), undefined)).toBe('cli');
    expect(paceOf(account({ provider: 'ollama' }), undefined)).toBe('free');
    expect(paceOf(account({ cap: null }), usage(5, 50))).toBe('none');
  });
  it('goes ok → fast → warn → reached as the month fills the cap', () => {
    expect(paceOf(account({}), usage(1, 9))).toBe('ok');
    expect(paceOf(account({}), usage(1, 11))).toBe('fast');
    expect(paceOf(account({}), usage(8, 9))).toBe('warn');
    expect(paceOf(account({}), usage(10, 10))).toBe('reached');
  });
});
