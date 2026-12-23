import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Markdown } from './markdown';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const html = (source: string, onLink?: (url: string) => void) =>
  renderToStaticMarkup(createElement(Markdown, { source, onLink }));

it('nests lists, with blank lines and code inside items', () => {
  expect(html('1. one\n   - a\n   - b\n\n2. two\n   more\n3. three')).toBe(
    '<ol start="1"><li>one<ul><li>a</li><li>b</li></ul></li><li>two\nmore</li><li>three</li></ol>',
  );
  const withCode = html('- run\n\n  ```sh\n  pnpm i\n    x\n  ```\n- done');
  expect(withCode).toContain('<code>pnpm i\n  x</code>');
  expect(withCode.match(/<li>/g)).toHaveLength(2);
  // A list cut by something else goes on from its number.
  expect(html('1. one\n\ntext\n\n2. two')).toContain('<ol start="2">');
  expect(html('- a\n\ntext')).toBe('<ul><li>a</li></ul><p>text</p>');
});

it('keeps an unfinished block while it streams', () => {
  expect(html('```js\nlet a')).toContain('<code>let a</code>');
  expect(html('-')).toBe('<p>-</p>');
});

it('links web addresses only where something opens them, and always shows the address', () => {
  const open = () => {};
  expect(html('see https://a.example/x_y_z.', open)).toContain('href="https://a.example/x_y_z"');
  expect(html('[bank](https://evil.example)', open)).toContain('(https://evil.example)');
  expect(html('[x](javascript:alert)', open)).not.toContain('href');
  expect(html('[x](file:///C:/a)', open)).not.toContain('href');
  expect(html('https://a.example')).not.toContain('href');
  expect(html('<img src=x onerror=alert(1)>', open)).not.toContain('<img');
});

it('keeps an escaped bar inside its table cell', () => {
  expect(html('| a | b |\n|---|---|\n| `x \\| y` | z |')).toContain(
    '<td><code>x | y</code></td><td>z</td>',
  );
});
