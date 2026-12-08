import { describe, expect, it } from 'vitest';
import { MAX_REFS, MAX_TEXT, snapshot, type AXNode } from './browser-agent';

const node = (
  nodeId: string,
  role: string,
  name = '',
  childIds: string[] = [],
  more: Partial<AXNode> = {},
): AXNode => ({
  nodeId,
  role: { value: role },
  name: { value: name },
  childIds,
  backendDOMNodeId: Number(nodeId) + 100,
  ...more,
});

describe('page snapshot', () => {
  it('gives the text and numbers what can be acted on', () => {
    const { text, refs } = snapshot([
      node('1', 'RootWebArea', 'Shop', ['2', '3', '5', '7']),
      node('2', 'heading', 'Welcome'),
      node('3', 'paragraph', '', ['4']),
      node('4', 'StaticText', 'Cheap   things\nhere'),
      node('5', 'textbox', 'search', ['6']),
      node('6', 'StaticText', 'typed text is not repeated'),
      node('7', 'button', 'Go', [], { ignored: true }),
    ]);
    expect(text).toBe('# Welcome\nCheap things here\n[1] textbox "search"');
    expect(refs.get(1)).toEqual({ backendNodeId: 105, role: 'textbox', name: 'search' });
    expect(refs.size).toBe(1);
  });

  it('stays within its limits on huge pages', () => {
    const links = Array.from({ length: MAX_REFS + 50 }, (_, i) => node(String(i + 2), 'link', 'x'));
    const big = snapshot([
      node(
        '1',
        'RootWebArea',
        '',
        links.map((l) => l.nodeId),
      ),
      ...links,
    ]);
    expect(big.refs.size).toBe(MAX_REFS);
    const words = Array.from({ length: 2000 }, (_, i) =>
      node(String(i + 2), 'paragraph', '', [`t${i}`]),
    );
    const texts = words.map((_, i) => node(`t${i}`, 'StaticText', 'y'.repeat(100)));
    const long = snapshot([
      node(
        '1',
        'RootWebArea',
        '',
        words.map((w) => w.nodeId),
      ),
      ...words,
      ...texts,
    ]);
    expect(long.text.length).toBeLessThanOrEqual(MAX_TEXT + 200);
  });
});
