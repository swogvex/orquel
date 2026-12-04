import { describe, expect, it } from 'vitest';
import { shuffled } from './ComparePanel';

describe('blind order', () => {
  it('keeps every model and puts each first about equally often', () => {
    const first = new Map<string, number>();
    for (let i = 0; i < 40_000; i++) {
      const order = shuffled(['a', 'b', 'c', 'd']);
      expect(order.toSorted()).toEqual(['a', 'b', 'c', 'd']);
      first.set(order[0] ?? '', (first.get(order[0] ?? '') ?? 0) + 1);
    }
    for (const n of first.values()) expect(Math.abs(n / 40_000 - 0.25)).toBeLessThan(0.02);
  });
});
