import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isTracker,
  loadError,
  numbered,
  parseTrackers,
  safeFileName,
  toUrl,
  zoneIdentifier,
} from './browser-rules';

describe('toUrl', () => {
  it('opens web addresses and bare hosts', () => {
    expect(toUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(toUrl('example.com')).toBe('https://example.com/');
    expect(toUrl('  docs.ollama.com/api  ')).toBe('https://docs.ollama.com/api');
    expect(toUrl('localhost:5173')).toBe('http://localhost:5173/');
    expect(toUrl('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x');
  });
  it('searches anything else, and never opens another scheme', () => {
    expect(toUrl('hnsw vs ivf')).toBe('https://duckduckgo.com/?q=hnsw%20vs%20ivf');
    expect(toUrl('file:///C:/Windows/win.ini')).toBeNull();
    expect(toUrl('chrome://settings')).toBeNull();
    expect(toUrl('javascript:alert(1)')).toMatch(/^https:\/\/duckduckgo\.com\//);
    expect(toUrl('data:text/html,hi')).toMatch(/^https:\/\/duckduckgo\.com\//);
    expect(toUrl('   ')).toBeNull();
    expect(toUrl('a'.repeat(5000))).toBeNull();
  });
});

describe('isTracker', () => {
  const list = parseTrackers('# comment\ngoogle-analytics.com\nhotjar.com\n');
  it('blocks listed domains and their subdomains as third parties', () => {
    expect(isTracker(list, 'www.google-analytics.com', 'news.example')).toBe(true);
    expect(isTracker(list, 'static.hotjar.com', null)).toBe(true);
    expect(isTracker(list, 'example.com', 'news.example')).toBe(false);
    expect(isTracker(list, 'notgoogle-analytics.com', 'news.example')).toBe(false);
  });
  it("lets a tracker's own site load", () => {
    expect(isTracker(list, 'static.hotjar.com', 'www.hotjar.com')).toBe(false);
    expect(isTracker(list, 'hotjar.com', 'hotjar.com')).toBe(false);
  });
  it('the bundled list loads and has no big false positive', () => {
    const bundled = parseTrackers(
      readFileSync(join(__dirname, '../../resources/trackers.txt'), 'utf8'),
    );
    expect(bundled.size).toBeGreaterThan(1000);
    for (const host of ['google.com', 'github.com', 'youtube.com', 'wikipedia.org'])
      expect(isTracker(bundled, host, 'example.com')).toBe(false);
    expect(isTracker(bundled, 'www.google-analytics.com', 'example.com')).toBe(true);
  });
});

describe('safeFileName', () => {
  it('keeps ordinary names', () => {
    expect(safeFileName('report 2026.pdf')).toBe('report 2026.pdf');
  });
  it('drops folders, reserved characters, device names and trailing dots', () => {
    expect(safeFileName('..\\..\\evil.exe')).toBe('evil.exe');
    expect(safeFileName('a/b/c:d?.txt')).toBe('c_d_.txt');
    expect(safeFileName('CON.txt')).toBe('_CON.txt');
    expect(safeFileName('nul')).toBe('_nul');
    expect(safeFileName('file.txt. . ')).toBe('file.txt');
    expect(safeFileName('photo\u202egnp.exe')).toBe('photo_gnp.exe');
    expect(safeFileName('')).toBe('download');
    expect(safeFileName('..')).toBe('download');
  });
  it('shortens long names but keeps the extension', () => {
    const name = safeFileName(`${'x'.repeat(300)}.pdf`);
    expect(name).toHaveLength(180);
    expect(name.endsWith('.pdf')).toBe(true);
  });
  it('numbers clashes before the extension', () => {
    expect(numbered('a.pdf', 0)).toBe('a.pdf');
    expect(numbered('a.pdf', 2)).toBe('a (2).pdf');
    expect(numbered('README', 1)).toBe('README (1)');
  });
});

describe('zoneIdentifier', () => {
  it('marks the file as from the internet, with a clean source address', () => {
    expect(zoneIdentifier('https://example.com/f.zip')).toBe(
      '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/f.zip\r\n',
    );
    expect(zoneIdentifier('https://user:pw@example.com/f.zip')).toBe(
      '[ZoneTransfer]\r\nZoneId=3\r\n',
    );
    expect(zoneIdentifier('blob:https://example.com/1')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n');
  });
});

describe('loadError', () => {
  it('groups Chromium error codes', () => {
    expect(loadError(-106)).toBe('offline');
    expect(loadError(-105)).toBe('dns');
    expect(loadError(-202)).toBe('certificate');
    expect(loadError(-102)).toBe('refused');
    expect(loadError(-118)).toBe('timeout');
    expect(loadError(-20)).toBe('stopped');
    expect(loadError(-300)).toBe('other');
  });
});
