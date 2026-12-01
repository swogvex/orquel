import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveAppPath } from './app-path';

const root = resolve('/srv/renderer');

describe('resolveAppPath', () => {
  it('resolves files inside the root', () => {
    expect(resolveAppPath(root, '/index.html')).toBe(join(root, 'index.html'));
    expect(resolveAppPath(root, '/assets/a%20b.js')).toBe(join(root, 'assets', 'a b.js'));
  });

  it.each(['/../secret', '/%2e%2e/secret', '/..%2fsecret', '/..%5csecret', '/', '/%E0%A4%A'])(
    'rejects %s',
    (pathname) => {
      expect(resolveAppPath(root, pathname)).toBeNull();
    },
  );

  it('rejects a sibling folder that shares the prefix', () => {
    expect(resolveAppPath(root, '/../renderer-evil/x.js')).toBeNull();
  });
});
