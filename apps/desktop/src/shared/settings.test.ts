import { describe, expect, it } from 'vitest';
import { DEFAULTS, loadSettings, parsePatch } from './settings';

describe('parsePatch', () => {
  it('accepts known keys with allowed values', () => {
    expect(parsePatch({ theme: 'day', textSize: 16, providerTint: false })).toEqual({
      theme: 'day',
      textSize: 16,
      providerTint: false,
    });
  });

  it.each([
    ['not an object', 'day'],
    ['null', null],
    ['an array', ['day']],
    ['empty', {}],
    ['unknown key', { theme: 'day', extra: 1 }],
    ['bad value', { theme: 'pink' }],
    ['wrong type', { textSize: '13' }],
    ['prototype key', JSON.parse('{"__proto__": {"theme": "day"}}')],
    ['inherited key name', { toString: 'x' }],
  ])('rejects %s', (_name, raw) => {
    expect(parsePatch(raw)).toBeNull();
  });
});

describe('loadSettings', () => {
  it('falls back to defaults for missing or corrupt data', () => {
    expect(loadSettings(undefined, 'es')).toEqual({ ...DEFAULTS, language: 'es' });
    expect(loadSettings('garbage', 'en')).toEqual({ ...DEFAULTS, language: 'en' });
  });

  it('keeps valid fields and drops invalid ones', () => {
    const s = loadSettings({ theme: 'day', density: 'huge', language: 'es', junk: 1 }, 'en');
    expect(s).toEqual({ ...DEFAULTS, theme: 'day', language: 'es' });
  });
});
