import { describe, expect, it } from 'vitest';
import { pickLanguage } from './index';

describe('pickLanguage', () => {
  it.each([
    ['es-ES', 'es'],
    ['es-419', 'es'],
    ['ES', 'es'],
    ['en-US', 'en'],
    ['fr-FR', 'en'],
    ['', 'en'],
  ])('%s → %s', (locale, lang) => {
    expect(pickLanguage(locale)).toBe(lang);
  });
});
