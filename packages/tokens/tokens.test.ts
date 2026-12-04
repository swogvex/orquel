import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');
const colorVars = (block: string) =>
  [...block.matchAll(/(--[\w-]+):\s*#/g)].map((m) => m[1]).sort();
const colors = (block: string) =>
  Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]),
  );

// WCAG 2.x relative luminance and contrast ratio.
const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const TEXT_TOKENS = [
  '--ink',
  '--mute',
  '--live',
  '--attention',
  '--danger',
  '--tint-claude',
  '--tint-openai',
  '--tint-gemini',
  '--tint-other',
];

describe('tokens.css', () => {
  const [night = '', day = ''] = css.split(":root[data-theme='day']");

  it('defines every colour for both themes', () => {
    expect(colorVars(day)).toEqual(colorVars(night));
  });

  it('keeps radius at 0', () => {
    expect(night).toMatch(/--radius:\s*0;/);
  });

  it.each([
    ['night', night],
    ['day', day],
  ])('every text colour reaches AA (4.5:1) on --bg and --panel in %s', (_name, block) => {
    const c = colors(block);
    for (const token of TEXT_TOKENS) {
      for (const ground of ['--bg', '--panel']) {
        const ratio = contrast(c[token] ?? '', c[ground] ?? '');
        expect(ratio, `${token} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    const close = contrast(c['--caption-close-ink'] ?? '', c['--caption-close'] ?? '');
    expect(close, 'close cross on its red').toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['night', night],
    ['day', day],
  ])('field and button borders reach 3:1 on --bg and --panel in %s', (_name, block) => {
    const c = colors(block);
    for (const ground of ['--bg', '--panel'])
      expect(
        contrast(c['--line-strong'] ?? '', c[ground] ?? ''),
        `--line-strong on ${ground}`,
      ).toBeGreaterThanOrEqual(3);
  });
});
