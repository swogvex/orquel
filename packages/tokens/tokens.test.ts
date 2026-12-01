import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');
const colorVars = (block: string) =>
  [...block.matchAll(/(--[\w-]+):\s*#/g)].map((m) => m[1]).sort();

describe('tokens.css', () => {
  const [night = '', day = ''] = css.split(":root[data-theme='day']");

  it('defines every colour for both themes', () => {
    expect(colorVars(day)).toEqual(colorVars(night));
  });

  it('keeps radius at 0', () => {
    expect(night).toMatch(/--radius:\s*0;/);
  });
});
